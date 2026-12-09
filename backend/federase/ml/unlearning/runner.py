"""Train FedAvg with contribution tracking, run the three unlearning baselines, compare.

Steps: (1) train the original federation with :class:`ContributionTracker`
storing every weighted delta, (2) check the influence identity
``w_0 + sum delta = w_T`` on the stored deltas, (3) run retrain / subtraction /
rollback for the configured target, (4) measure every model against the
retrained reference and record a comparison table in results.json.
"""

import time
from pathlib import Path
from typing import Any, Final

from federase.core.config import CoreSettings, ExperimentConfig
from federase.core.logging import get_logger
from federase.core.provenance import runtime_environment
from federase.ml.contribution.tracker import (
    ContributionTracker,
    FileContributionRepository,
    reconstruct,
)
from federase.ml.experiment import (
    RunOutcome,
    build_federation,
    dataset_record,
    initial_model,
    load_training_data,
    model_factory,
    partition_record,
    recorded_run,
    resolve_device,
)
from federase.ml.federated.fedavg import run_fedavg
from federase.ml.models.cnn import count_parameters
from federase.ml.training.checkpoint import load_checkpoint, save_checkpoint
from federase.ml.unlearning.baselines import (
    UnlearningCost,
    communication_bytes,
    model_bytes,
    retrain_without,
    rollback_and_continue,
    subtract_contributions,
)
from federase.ml.unlearning.metrics import measure

__all__ = ["METHODS", "format_comparison", "run_unlearning_baselines"]

METHODS: Final = ("original", "retrain", "subtraction", "rollback")
_LABELS: Final = {
    "original": "original (no unlearning)",
    "retrain": "retrain (reference)",
    "subtraction": "subtraction",
    "rollback": "rollback + continue",
}

_log = get_logger("federase.ml.unlearning")


def _dir_bytes(path: Path) -> int:
    return sum(f.stat().st_size for f in path.rglob("*") if f.is_file())


def run_unlearning_baselines(
    config: ExperimentConfig, settings: CoreSettings, *, config_path: Path | None = None
) -> RunOutcome:
    """Run the whole comparison for ``config.unlearning.target_client`` and record it."""
    unlearning = config.unlearning
    if config.kind != "fedavg" or unlearning is None:
        raise ValueError("unlearning baselines need kind 'fedavg' and an unlearning section")
    target = unlearning.target_client
    with recorded_run(
        config, settings, config_path=config_path, procedure="unlearning_baselines"
    ) as run:
        device = resolve_device(config.runtime.device)
        run.results["environment"] = runtime_environment(device)
        prepared = load_training_data(config, settings)
        data = prepared.data
        model = initial_model(config, data, device)
        federation = build_federation(config, prepared, device, run.run_dir)
        setup = federation.setup
        if federation.target_data is None:  # unreachable: unlearning section is set
            raise ValueError("no target data")
        run.results["canary"] = federation.canary or {"enabled": False}

        # (1) original training with contribution tracking
        original_dir = run.checkpoint_dir / "original"
        repository = FileContributionRepository(run.checkpoint_dir / "contributions")
        tracker = ContributionTracker(repository, run_id=run.run_id, relative_to=run.root)
        started = time.perf_counter()
        rounds = run_fedavg(
            model,
            setup,
            checkpoint_dir=original_dir,
            checkpoint_metadata={"run_id": run.run_id, "config_hash": config.config_hash()},
            tracker=tracker,
        )
        original_seconds = time.perf_counter() - started
        initial_checkpoint = original_dir / "round_000.json"
        final_checkpoint = original_dir / f"round_{setup.rounds:03d}.json"

        # (2) influence identity on the stored deltas
        records = repository.records()
        rebuilt = reconstruct(load_checkpoint(initial_checkpoint).state_dict, repository, records)
        final_state = {k: v.detach().cpu() for k, v in model.state_dict().items()}
        reconstruction_error = max(
            float((rebuilt[k].double() - final_state[k].double()).abs().max()) for k in rebuilt
        )
        _log.info(
            "contributions.reconstructed", records=len(records), max_abs_error=reconstruction_error
        )

        # (3) baselines, each producing a new model
        factory = model_factory(config, data, device)
        unlearned = [
            retrain_without(
                target, setup, initial_checkpoint=initial_checkpoint, model_factory=factory
            ),
            subtract_contributions(
                target,
                final_checkpoint=final_checkpoint,
                repository=repository,
                model_factory=factory,
                normalization=setup.normalization,
            ),
            rollback_and_continue(
                target, setup, checkpoint_dir=original_dir, model_factory=factory
            ),
        ]
        for result in unlearned:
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

        # (4) measure against the retrained reference
        models = {"original": (model, setup.normalization)} | {
            r.method: (r.model, r.normalization) for r in unlearned
        }
        metrics = measure(
            models,
            reference="retrain",
            target=federation.target_data,
            test=data.test,
            num_classes=data.num_classes,
            canary_label=unlearning.canary_label if federation.canary else None,
            device=device,
            batch_size=config.runtime.eval_batch_size,
        )
        per_model = model_bytes(final_state)
        tracking_bytes = _dir_bytes(original_dir) + _dir_bytes(repository.root)
        costs = {
            "original": UnlearningCost(
                original_seconds,
                setup.rounds,
                communication_bytes(setup, 1, per_model),
                tracking_bytes,
            )
        } | {r.method: r.cost for r in unlearned}
        run.results["target"] = {
            "client_id": target,
            "join_round": setup.join_round(target),
            "train_samples": len(federation.target_data),
        }
        run.results["comparison"] = [
            {"method": name, **metrics[name].to_dict(), **costs[name].to_dict()} for name in METHODS
        ]
        run.results["comparison_notes"] = {
            "reference": "retrain",
            "original_cost": "training cost of the original run; storage = all checkpoints "
            "and stored contributions it wrote",
            "metrics": "see federase.ml.unlearning.metrics and docs/influence.md",
        }
        run.results["baselines"] = {r.method: r.details for r in unlearned}
        run.results["contributions"] = {
            "repository": run.rel(repository.root),
            "records": len(records),
            "storage_bytes": _dir_bytes(repository.root),
            "reconstruction_max_abs_error": reconstruction_error,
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
                for r in records
            ],
        }
        run.results["original_training"] = {
            "partition": partition_record(federation, run),
            "rounds": [result.to_dict(relative_to=run.root) for result in rounds],
            "seconds": original_seconds,
        }
        run.results["dataset"] = dataset_record(prepared, setup.normalization, run.root)
        run.results["model"] = {"name": config.model.name, "parameters": count_parameters(model)}
    return RunOutcome(run.run_id, run.results_path, run.results)


def _signed(value: float | None) -> str:
    return "     n/a" if value is None else f"{value:+8.4f}"


def format_comparison(rows: list[dict[str, Any]]) -> str:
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
