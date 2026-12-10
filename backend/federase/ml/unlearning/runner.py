"""End-to-end unlearning runs on a configured federation.

Both procedures first train the original federation with a
:class:`ContributionTracker` storing every weighted delta, and check the
influence identity ``w_0 + sum delta = w_T`` on the stored deltas. Then:

* :func:`run_unlearning_baselines` runs retrain / subtraction / rollback (and
  FedErase when a policy file is configured) and records a comparison table.
* :func:`run_unlearning_orchestrator` runs the escalation ladder and records
  every decision, version, verification and event.
"""

import statistics
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, replace
from pathlib import Path
from typing import Any, Final

import torch
from torch import nn

from federase.core.config import CoreSettings, ExperimentConfig, UnlearningConfig
from federase.core.logging import get_logger
from federase.core.provenance import runtime_environment
from federase.ml.contribution.tracker import (
    ContributionRecord,
    ContributionRepository,
    ContributionTracker,
    FileContributionRepository,
    reconstruct,
)
from federase.ml.datasets.medmnist_loader import sha256_file
from federase.ml.events import ListEventEmitter
from federase.ml.experiment import (
    Federation,
    RunOutcome,
    RunRecord,
    TrainingData,
    build_federation,
    dataset_record,
    initial_model,
    load_training_data,
    model_factory,
    partition_record,
    recorded_run,
    resolve_device,
)
from federase.ml.federated.fedavg import (
    ClientUpdate,
    FedAvgSetup,
    RoundResult,
    RoundSummary,
    UpdateTracker,
    run_fedavg,
)
from federase.ml.models.cnn import count_parameters
from federase.ml.resources.policy import decide
from federase.ml.resources.simulator import (
    ResourceProfiles,
    conditions,
    load_resource_profiles,
)
from federase.ml.training.checkpoint import load_checkpoint, save_checkpoint
from federase.ml.unlearning.baselines import (
    ModelFactory,
    UnlearnedModel,
    UnlearningCost,
    communication_bytes,
    model_bytes,
    retrain_without,
    rollback_and_continue,
    subtract_contributions,
)
from federase.ml.unlearning.fed_erase import fed_erase
from federase.ml.unlearning.metrics import Evaluator, evaluation_harness, measure
from federase.ml.unlearning.orchestrator import (
    FedErasePolicyFile,
    UnlearningContext,
    load_policy_file,
    run_ladder,
)

__all__ = [
    "AGGREGATED",
    "METHODS",
    "NOT_PROVEN",
    "TrainedOriginal",
    "aggregate_comparisons",
    "format_aggregate",
    "format_comparison",
    "load_original",
    "load_unlearning_inputs",
    "run_unlearning_baselines",
    "run_unlearning_orchestrator",
    "save_unlearned",
    "train_original",
]

METHODS: Final = ("original", "retrain", "subtraction", "rollback", "fed_erase")
NOT_PROVEN: Final = "Approximate unlearning: measured, not proven."
_LABELS: Final = {
    "original": "original (no unlearning)",
    "retrain": "retrain (reference)",
    "subtraction": "subtraction",
    "rollback": "rollback + continue",
    "fed_erase": "FedErase",
}

_log = get_logger("federase.ml.unlearning")


def _dir_bytes(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


@dataclass(frozen=True)
class TrainedOriginal:
    """The original federation after tracked training, with its stored artefacts.

    ``target_client`` is the hospital to unlearn. It defaults to the config's
    ``unlearning.target_client`` (the hospital that carries the canaries), but the
    platform may unlearn any participating hospital; canary metrics then do not apply.
    """

    config: ExperimentConfig
    unlearning: UnlearningConfig
    device: torch.device
    prepared: TrainingData
    federation: Federation
    model: nn.Module
    repository: ContributionRepository
    original_dir: Path
    rounds: list[RoundResult]
    seconds: float
    records: list[ContributionRecord]
    reconstruction_error: float
    factory: ModelFactory
    target_client: str

    @property
    def setup(self) -> FedAvgSetup:
        """The original FedAvg setup."""
        return self.federation.setup

    @property
    def target(self) -> str:
        """The hospital to unlearn."""
        return self.target_client

    @property
    def canary_target(self) -> bool:
        """Whether the target is the hospital whose data carries the canaries."""
        return self.target == self.unlearning.target_client and self.federation.canary is not None

    def context(self, run_id: str) -> UnlearningContext:
        """Read-only context for the unlearning methods (remaining validation only)."""
        return UnlearningContext(
            target=self.target,
            setup=self.setup,
            checkpoint_dir=self.original_dir,
            repository=self.repository,
            model_factory=self.factory,
            validation=self.federation.validation_without(self.target),
            run_id=run_id,
        )

    def evaluator(self) -> Evaluator:
        """Evaluation harness: the target's training data (as trained) and the test split."""
        if self.target == self.unlearning.target_client and self.federation.target_data is not None:
            target_data = self.federation.target_data  # with canaries, as trained
        else:
            target_data = next(c for c in self.setup.clients if c.client_id == self.target).data
        return evaluation_harness(
            target=target_data,
            test=self.prepared.data.test,
            num_classes=self.prepared.data.num_classes,
            canary_label=self.unlearning.canary_label if self.canary_target else None,
            device=self.device,
            batch_size=self.config.runtime.eval_batch_size,
        )


class _Tee:
    """Forward tracker callbacks to several trackers, in order."""

    def __init__(self, *trackers: UpdateTracker) -> None:
        self._trackers = trackers

    def on_client_update(self, update: ClientUpdate) -> None:
        for tracker in self._trackers:
            tracker.on_client_update(update)

    def on_round_end(self, summary: RoundSummary) -> None:
        for tracker in self._trackers:
            tracker.on_round_end(summary)


def _prepare(
    config: ExperimentConfig, settings: CoreSettings, run: RunRecord, exclude: Sequence[str]
) -> tuple[UnlearningConfig, torch.device, TrainingData, Federation]:
    """Load data and build the federation (minus ``exclude``), recording both in ``run``."""
    unlearning = config.unlearning
    if config.kind != "fedavg" or unlearning is None:
        raise ValueError("unlearning runs need kind 'fedavg' and an unlearning section")
    device = resolve_device(config.runtime.device)
    run.results["environment"] = runtime_environment(device)
    prepared = load_training_data(config, settings)
    federation = build_federation(config, prepared, device, run.run_dir)
    setup = federation.setup
    for client_id in exclude:
        setup = setup.without(client_id, renormalize=True)
    if exclude:
        federation = replace(federation, setup=setup)
        run.results["excluded_clients"] = sorted(exclude)
    run.results["canary"] = federation.canary or {"enabled": False}
    return unlearning, device, prepared, federation


def _reconstruction_error(
    original_dir: Path, repository: ContributionRepository, final: Mapping[str, torch.Tensor]
) -> tuple[list[ContributionRecord], float]:
    records = repository.records()
    rebuilt = reconstruct(
        load_checkpoint(original_dir / "round_000.json").state_dict, repository, records
    )
    error = max(float((rebuilt[k].double() - final[k].double()).abs().max()) for k in rebuilt)
    _log.info("contributions.reconstructed", records=len(records), max_abs_error=error)
    return records, error


def train_original(
    config: ExperimentConfig,
    settings: CoreSettings,
    run: RunRecord,
    *,
    repository: ContributionRepository | None = None,
    observer: UpdateTracker | None = None,
    on_round_start: Callable[[int, tuple[str, ...]], None] | None = None,
    on_prepared: Callable[[TrainingData, Federation], None] | None = None,
    exclude: Sequence[str] = (),
) -> TrainedOriginal:
    """Train the federation (minus ``exclude``) while storing every weighted delta.

    Args:
        config: A ``fedavg`` config with an ``unlearning`` section.
        settings: Directories.
        run: The run record (directories, results).
        repository: Where contributions go (default: files under the run's checkpoints).
        observer: Extra tracker receiving every update/round (progress reporting).
        on_round_start: Called with each round's index and participants.
        on_prepared: Called once the data is loaded and split, before round 1.
        exclude: Hospitals left out of the federation entirely.
    """
    unlearning, device, prepared, federation = _prepare(config, settings, run, exclude)
    if on_prepared is not None:
        on_prepared(prepared, federation)
    model = initial_model(config, prepared.data, device)
    original_dir = run.checkpoint_dir / "original"
    if repository is None:
        repository = FileContributionRepository(run.checkpoint_dir / "contributions")
    tracker: UpdateTracker = ContributionTracker(
        repository, run_id=run.run_id, relative_to=run.root
    )
    if observer is not None:
        tracker = _Tee(tracker, observer)
    started = time.perf_counter()
    rounds = run_fedavg(
        model,
        federation.setup,
        checkpoint_dir=original_dir,
        checkpoint_metadata={"run_id": run.run_id, "config_hash": config.config_hash()},
        tracker=tracker,
        on_round_start=on_round_start,
    )
    seconds = time.perf_counter() - started
    final_state = {k: v.detach().cpu() for k, v in model.state_dict().items()}
    records, error = _reconstruction_error(original_dir, repository, final_state)
    return TrainedOriginal(
        config=config,
        unlearning=unlearning,
        device=device,
        prepared=prepared,
        federation=federation,
        model=model,
        repository=repository,
        original_dir=original_dir,
        rounds=rounds,
        seconds=seconds,
        records=records,
        reconstruction_error=error,
        factory=model_factory(config, prepared.data, device),
        target_client=unlearning.target_client,
    )


def load_original(
    config: ExperimentConfig,
    settings: CoreSettings,
    run: RunRecord,
    *,
    original_dir: Path,
    repository: ContributionRepository,
    target: str,
    exclude: Sequence[str] = (),
) -> TrainedOriginal:
    """Rebuild a previously trained federation from its config and stored artefacts.

    The partition is deterministic in the config, so the data split is rebuilt
    rather than stored (``run``'s partition.json can be compared with the
    original's). The final checkpoint is hash-checked on load, and the stored
    deltas must reconstruct it (the error is returned in ``reconstruction_error``).

    Raises:
        ValueError: If ``target`` is not part of the federation.
    """
    unlearning, device, prepared, federation = _prepare(config, settings, run, exclude)
    if target not in {c.client_id for c in federation.setup.clients}:
        raise ValueError(f"{target!r} is not part of this federation")
    model = initial_model(config, prepared.data, device)
    final = load_checkpoint(original_dir / f"round_{federation.setup.rounds:03d}.json")
    model.load_state_dict(final.state_dict)
    records, error = _reconstruction_error(original_dir, repository, final.state_dict)
    return TrainedOriginal(
        config=config,
        unlearning=unlearning,
        device=device,
        prepared=prepared,
        federation=federation,
        model=model,
        repository=repository,
        original_dir=original_dir,
        rounds=[],
        seconds=0.0,
        records=records,
        reconstruction_error=error,
        factory=model_factory(config, prepared.data, device),
        target_client=target,
    )


def _record_original(run: RunRecord, original: TrainedOriginal) -> None:
    results = run.results
    target_data = original.federation.target_data
    results["target"] = {
        "client_id": original.target,
        "join_round": original.setup.join_round(original.target),
        "train_samples": 0 if target_data is None else len(target_data),
    }
    results["contributions"] = {
        "repository": run.rel(original.repository.root),
        "records": len(original.records),
        "storage_bytes": _dir_bytes(original.repository.root),
        "reconstruction_max_abs_error": original.reconstruction_error,
        "per_record": [
            {
                "client_id": r.client_id,
                "round": r.round_index,
                "weight": r.weight,
                "update_l2_norm": r.update_l2_norm,
                "weighted_delta_l2_norm": r.weighted_delta_l2_norm,
                "cosine_to_aggregate": r.cosine_to_aggregate,
                "delta_sha256": None if r.delta is None else r.delta.sha256,
            }
            for r in original.records
        ],
    }
    results["original_training"] = {
        "partition": partition_record(original.federation, run),
        "rounds": [result.to_dict(relative_to=run.root) for result in original.rounds],
        "seconds": original.seconds,
    }
    results["dataset"] = dataset_record(original.prepared, original.setup.normalization, run.root)
    results["model"] = {
        "name": original.config.model.name,
        "parameters": count_parameters(original.model),
    }


def load_unlearning_inputs(
    unlearning: UnlearningConfig, settings: CoreSettings
) -> tuple[FedErasePolicyFile, ResourceProfiles, dict[str, Any]] | None:
    """Policy and resource files named by the config (None if not configured)."""
    if unlearning.policy_file is None or unlearning.resources_file is None:
        return None
    policy_path = settings.resolve(unlearning.policy_file)
    resources_path = settings.resolve(unlearning.resources_file)
    policy, profiles = load_policy_file(policy_path), load_resource_profiles(resources_path)
    record = {
        "urgency": unlearning.urgency,
        "policy_file": {
            "path": unlearning.policy_file,
            "sha256": sha256_file(policy_path),
            "content": policy.model_dump(mode="json"),
        },
        "resources_file": {
            "path": unlearning.resources_file,
            "sha256": sha256_file(resources_path),
            "content": profiles.model_dump(mode="json"),
        },
        "note": "Policy thresholds are configurable heuristics, not proven optimal. "
        "Resource profiles are simulated.",
    }
    return policy, profiles, record


def save_unlearned(run: RunRecord, result: UnlearnedModel, target: str) -> None:
    """Checkpoint an unlearned model under the run and record its path and hash."""
    info = save_checkpoint(
        run.checkpoint_dir / "unlearned",
        result.method,
        result.model.state_dict(),
        {"run_id": run.run_id, "method": result.method, "target": target},
    )
    result.details["checkpoint"] = {
        "path": run.rel(info.metadata_path),
        "state_sha256": info.state_sha256,
    }
    _log.info("unlearning.done", method=result.method, **result.cost.to_dict())


def run_unlearning_baselines(
    config: ExperimentConfig, settings: CoreSettings, *, config_path: Path | None = None
) -> RunOutcome:
    """Train, then compare retrain / subtraction / rollback (+ FedErase) for the target."""
    if config.unlearning is None:
        raise ValueError("unlearning runs need an unlearning section")
    inputs = load_unlearning_inputs(config.unlearning, settings)
    with recorded_run(
        config, settings, config_path=config_path, procedure="unlearning_baselines"
    ) as run:
        original = train_original(config, settings, run)
        setup, target = original.setup, original.target
        unlearned = [
            retrain_without(
                target,
                setup,
                initial_checkpoint=original.original_dir / "round_000.json",
                model_factory=original.factory,
            ),
            subtract_contributions(
                target,
                final_checkpoint=original.original_dir / f"round_{setup.rounds:03d}.json",
                repository=original.repository,
                model_factory=original.factory,
                normalization=setup.normalization,
            ),
            rollback_and_continue(
                target, setup, checkpoint_dir=original.original_dir, model_factory=original.factory
            ),
        ]
        if inputs is not None:
            policy, profiles, inputs_record = inputs
            run.results["unlearning_inputs"] = inputs_record
            ctx = original.context(run.run_id)
            decision = decide(
                conditions(profiles, ctx.remaining_ids),
                config.unlearning.urgency,
                policy.policy,
                rollback_available=ctx.rollback_available,
            )
            emitter = ListEventEmitter()
            result = fed_erase(
                target,
                setup,
                final_checkpoint=ctx.final_checkpoint,
                repository=ctx.repository,
                model_factory=ctx.model_factory,
                validation=ctx.validation,
                settings=policy.fed_erase,
                repair_settings=policy.repair,
                repair_rounds=decision.repair_rounds,
                compress=decision.compress,
                emitter=emitter,
            )
            result.details["policy_decision"] = decision.to_dict()
            result.details["events"] = len(emitter.events)
            unlearned.append(result)
        for result in unlearned:
            save_unlearned(run, result, target)

        models = {"original": (original.model, setup.normalization)} | {
            r.method: (r.model, r.normalization) for r in unlearned
        }
        metrics = measure(models, reference="retrain", evaluator=original.evaluator())
        per_model = model_bytes(original.model.state_dict())
        tracking_bytes = _dir_bytes(original.original_dir) + _dir_bytes(original.repository.root)
        costs = {
            "original": UnlearningCost(
                original.seconds,
                setup.rounds,
                communication_bytes(setup, 1, per_model),
                tracking_bytes,
            )
        } | {r.method: r.cost for r in unlearned}
        run.results["comparison"] = [
            {"method": name, **metrics[name].to_dict(), **costs[name].to_dict()}
            for name in METHODS
            if name in metrics
        ]
        run.results["comparison_notes"] = {
            "reference": "retrain",
            "original_cost": "training cost of the original run; storage = all checkpoints "
            "and stored contributions it wrote",
            "metrics": "see federase.ml.unlearning.metrics and docs/influence.md",
            "not_proven": NOT_PROVEN,
        }
        run.results["baselines"] = {r.method: r.details for r in unlearned}
        _record_original(run, original)
    return RunOutcome(run.run_id, run.results_path, run.results)


def run_unlearning_orchestrator(
    config: ExperimentConfig, settings: CoreSettings, *, config_path: Path | None = None
) -> RunOutcome:
    """Train, then walk the FedErase escalation ladder for the target and record it all."""
    if config.unlearning is None:
        raise ValueError("unlearning runs need an unlearning section")
    inputs = load_unlearning_inputs(config.unlearning, settings)
    if inputs is None:
        raise ValueError("the orchestrator needs unlearning.policy_file and resources_file")
    policy, profiles, inputs_record = inputs
    with recorded_run(
        config, settings, config_path=config_path, procedure="unlearning_orchestrator"
    ) as run:
        run.results["unlearning_inputs"] = inputs_record
        original = train_original(config, settings, run)
        ctx = original.context(run.run_id)
        reference = retrain_without(
            ctx.target,
            ctx.setup,
            initial_checkpoint=original.original_dir / "round_000.json",
            model_factory=ctx.model_factory,
        )
        save_unlearned(run, reference, ctx.target)
        emitter = ListEventEmitter()
        ladder = run_ladder(
            ctx,
            reference=reference,
            evaluator=original.evaluator(),
            policy=policy,
            profiles=profiles,
            urgency=config.unlearning.urgency,
            emitter=emitter,
            versions_dir=run.checkpoint_dir / "versions",
            relative_to=run.root,
        )
        run.results["reference"] = {
            "method": "retrain",
            "cost": reference.cost.to_dict(),
            "details": reference.details,
            "note": "Verification reference. Its cost is evaluation overhead, not part of "
            "any rung's cost (except the retrain rung, which reuses it).",
        }
        run.results["ladder"] = ladder.to_dict()
        run.results["events"] = [event.to_dict() for event in emitter.events]
        run.results["not_proven"] = NOT_PROVEN
        _record_original(run, original)
    return RunOutcome(run.run_id, run.results_path, run.results)


def _signed(value: float | None) -> str:
    return "     n/a" if value is None else f"{value:+8.4f}"


def format_comparison(rows: list[Mapping[str, Any]]) -> str:
    """Render the comparison rows of a results record as a fixed-width table."""
    header = (
        f"{'method':<25}{'test_acc':>9}{'test_loss':>10}{'target_acc':>11}{'forget_gap':>11}"
        f"{'canary':>8}{'canary_gap':>11}{'dist_ref':>9}{'wall_s':>8}{'rounds':>7}"
        f"{'comm_MB':>9}{'store_MB':>9}"
    )
    lines = [header, "-" * len(header)]
    for row in rows:
        canary = "   n/a" if row["canary_success"] is None else f"{row['canary_success']:.4f}"
        lines.append(
            f"{_LABELS.get(row['method'], row['method']):<25}{row['test_accuracy']:>9.4f}"
            f"{row['test_loss']:>10.4f}{row['target_accuracy']:>11.4f}"
            f"{_signed(row['forgetting_gap']):>11}{canary:>8}{_signed(row['canary_gap']):>11}"
            f"{row['distance_to_reference']:>9.4f}{row['wall_seconds']:>8.1f}{row['rounds']:>7}"
            f"{row['bytes_communicated'] / 1e6:>9.2f}{row['storage_bytes'] / 1e6:>9.2f}"
        )
    return "\n".join(lines)


AGGREGATED: Final = (
    "test_accuracy",
    "test_loss",
    "utility_drop",
    "target_accuracy",
    "forgetting_gap",
    "canary_success",
    "canary_gap",
    "distance_to_reference",
    "wall_seconds",
    "rounds",
    "bytes_communicated",
    "storage_bytes",
)


def aggregate_comparisons(
    results: Sequence[Mapping[str, Any]],
) -> dict[str, dict[str, dict[str, Any] | None]]:
    """Mean and sample standard deviation (n - 1) of every metric, per method, over runs.

    Only methods present in every run are aggregated; a metric that is missing in
    any run (e.g. canaries off) is None.
    """
    present = [
        m
        for m in METHODS
        if all(any(r["method"] == m for r in res["comparison"]) for res in results)
    ]
    summary: dict[str, dict[str, dict[str, Any] | None]] = {}
    for method in present:
        rows = [next(r for r in res["comparison"] if r["method"] == method) for res in results]
        summary[method] = {}
        for metric in AGGREGATED:
            values = [row[metric] for row in rows]
            if any(v is None for v in values):
                summary[method][metric] = None
                continue
            summary[method][metric] = {
                "mean": statistics.fmean(values),
                "std": statistics.stdev(values) if len(values) > 1 else 0.0,
                "values": values,
            }
    return summary


def format_aggregate(summary: Mapping[str, Mapping[str, Mapping[str, Any] | None]]) -> str:
    """Fixed-width ``mean +/- std`` table of :func:`aggregate_comparisons` output (ASCII only)."""
    columns = (
        ("test_acc", "test_accuracy", 1.0, 4),
        ("target_acc", "target_accuracy", 1.0, 4),
        ("forget_gap", "forgetting_gap", 1.0, 4),
        ("canary_gap", "canary_gap", 1.0, 4),
        ("dist_ref", "distance_to_reference", 1.0, 3),
        ("wall_s", "wall_seconds", 1.0, 1),
        ("rounds", "rounds", 1.0, 1),
        ("comm_MB", "bytes_communicated", 1e-6, 2),
        ("store_MB", "storage_bytes", 1e-6, 2),
    )
    header = f"{'method':<25}" + "".join(f"{name:>17}" for name, *_ in columns)
    lines = [header, "-" * len(header)]
    for method, metrics in summary.items():
        cells = []
        for _, key, scale, digits in columns:
            stat = metrics.get(key)
            cells.append(
                "n/a"
                if stat is None
                else f"{stat['mean'] * scale:.{digits}f}+/-{stat['std'] * scale:.{digits}f}"
            )
        lines.append(f"{_LABELS.get(method, method):<25}" + "".join(f"{c:>17}" for c in cells))
    return "\n".join(lines)
