"""The escalation ladder: FedErase -> extra repair -> rollback + continue -> full retrain.

For each rung the policy (``federase.ml.resources.policy``) decides whether and
how to run it from the remaining hospitals' resource conditions, the urgency and
the last verification failure. Every attempt produces a NEW model version
(checkpointed with its hashes) that is verified against the retrained reference.
The first version that passes is promoted to ``active`` and the previous active
version is marked ``superseded``; failed versions are ``rejected``. If the last
rung fails, nothing is promoted and the original stays active, which the result
states explicitly. The original model and its checkpoints are only read.
"""

import copy
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Literal

from federase.core.config import StrictModel, Urgency, read_yaml_mapping, validate_config
from federase.core.provenance import utc_now
from federase.core.seeding import derive_seed
from federase.ml.contribution.tracker import ContributionRepository
from federase.ml.datasets.medmnist_loader import Split
from federase.ml.events import EventEmitter
from federase.ml.federated.fedavg import FedAvgSetup
from federase.ml.resources.policy import PolicyDecision, PolicyThresholds, Strategy, decide
from federase.ml.resources.simulator import ResourceProfiles, conditions, round_network_seconds
from federase.ml.training.checkpoint import load_checkpoint, save_checkpoint
from federase.ml.unlearning.baselines import (
    ModelFactory,
    UnlearnedModel,
    UnlearningCost,
    model_bytes,
    rollback_and_continue,
)
from federase.ml.unlearning.fed_erase import FedEraseSettings, fed_erase
from federase.ml.unlearning.metrics import Evaluator, ModelEvaluation, parameter_distance
from federase.ml.unlearning.probe import DistanceProbe
from federase.ml.unlearning.repair import RepairSettings, repair
from federase.ml.unlearning.verification import (
    VerificationResult,
    VerificationThresholds,
    verify,
)

__all__ = [
    "Attempt",
    "FedErasePolicyFile",
    "LadderResult",
    "ModelVersion",
    "UnlearningContext",
    "load_policy_file",
    "run_ladder",
]

VersionStatus = Literal["active", "superseded", "rejected"]


class FedErasePolicyFile(StrictModel):
    """The policy YAML: policy thresholds, FedErase, repair and verification settings."""

    schema_version: Literal[1] = 1
    policy: PolicyThresholds
    fed_erase: FedEraseSettings
    repair: RepairSettings
    verification: VerificationThresholds


def load_policy_file(path: Path) -> FedErasePolicyFile:
    """Read and validate a policy YAML file.

    Raises:
        ConfigError: If the file is unreadable or invalid.
    """
    return validate_config(
        FedErasePolicyFile, read_yaml_mapping(path, what="unlearning policy"), source=str(path)
    )


@dataclass(frozen=True)
class UnlearningContext:
    """The trained original federation and its stored artefacts (all read-only).

    ``validation`` must hold only the REMAINING hospitals' validation data.
    """

    target: str
    setup: FedAvgSetup
    checkpoint_dir: Path
    repository: ContributionRepository
    model_factory: ModelFactory
    validation: Split
    run_id: str

    @property
    def final_checkpoint(self) -> Path:
        """The original's final global checkpoint."""
        return self.checkpoint_dir / f"round_{self.setup.rounds:03d}.json"

    @property
    def rollback_available(self) -> bool:
        """Whether a global checkpoint from before the target's first round exists."""
        join = self.setup.join_round(self.target)
        return join > 1 and (self.checkpoint_dir / f"round_{join - 1:03d}.json").is_file()

    @property
    def remaining_ids(self) -> tuple[str, ...]:
        """Hospitals other than the target."""
        return tuple(c.client_id for c in self.setup.clients if c.client_id != self.target)


@dataclass
class ModelVersion:
    """A registered model version (mutable status)."""

    version: int
    strategy: str
    parent: int | None
    status: VersionStatus
    state_sha256: str
    checkpoint: str
    created_at: str

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return dict(self.__dict__)


@dataclass(frozen=True)
class Attempt:
    """One rung: the policy decision, the version it produced, its cost and verification."""

    index: int
    decision: PolicyDecision
    version: int
    cost: UnlearningCost
    simulated_network_seconds: float
    verification: VerificationResult
    details: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {
            "attempt": self.index,
            "strategy": self.decision.strategy,
            "decision": self.decision.to_dict(),
            "version": self.version,
            "cost": self.cost.to_dict(),
            "simulated_network_seconds": self.simulated_network_seconds,
            "verification": self.verification.to_dict(),
            "details": self.details,
        }


@dataclass(frozen=True)
class LadderResult:
    """Everything the ladder did, and which version (if any) became active."""

    attempts: tuple[Attempt, ...]
    versions: tuple[ModelVersion, ...]
    promoted: int | None
    final_decision: PolicyDecision | None
    original: ModelEvaluation
    reference: ModelEvaluation
    original_distance: float
    models: dict[int, UnlearnedModel] = field(repr=False)

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation (models excluded)."""
        total = {
            key: sum(getattr(a.cost, key) for a in self.attempts)
            for key in ("wall_seconds", "rounds", "bytes_communicated", "storage_bytes")
        }
        return {
            "outcome": "promoted" if self.promoted is not None else "not_promoted",
            "promoted_version": self.promoted,
            "active_version": next(v.version for v in self.versions if v.status == "active"),
            "attempts": [a.to_dict() for a in self.attempts],
            "versions": [v.to_dict() for v in self.versions],
            "final_decision": None
            if self.final_decision is None
            else self.final_decision.to_dict(),
            "original": self.original.to_dict(),
            "reference": self.reference.to_dict(),
            "original_distance_to_reference": self.original_distance,
            "total_cost": total,
        }


def _copy(model: UnlearnedModel, method: str, **details: Any) -> UnlearnedModel:
    return UnlearnedModel(
        method,
        copy.deepcopy(model.model),
        model.normalization,
        model.cost,
        {**model.details, **details},
    )


def _run_rung(
    decision: PolicyDecision,
    ctx: UnlearningContext,
    *,
    policy: FedErasePolicyFile,
    reference: UnlearnedModel,
    previous: UnlearnedModel | None,
    emitter: EventEmitter,
    probe: DistanceProbe | None = None,
) -> UnlearnedModel:
    setup, target = ctx.setup, ctx.target
    if decision.strategy == "fed_erase":
        return fed_erase(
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
            probe=probe,
        )
    if decision.strategy == "extra_repair":
        if previous is None:
            raise ValueError("extra_repair needs a previous FedErase model")
        started = time.perf_counter()
        model = ctx.model_factory()
        model.load_state_dict(previous.model.state_dict())
        result = repair(
            model,
            setup.without(target, renormalize=False),
            max_rounds=decision.repair_rounds,
            compress=decision.compress,
            validation=ctx.validation,
            seed=derive_seed(setup.seed, "repair", "extra_repair"),
            recovery_target=None,  # runs every round: the failure was not (only) utility
            emitter=emitter,
            label="extra_repair",
            per_model_bytes=model_bytes(model.state_dict()),
            probe=probe,
        )
        cost = UnlearningCost(
            time.perf_counter() - started, result.rounds_run, result.bytes_communicated, 0
        )
        return UnlearnedModel(
            "extra_repair", model, previous.normalization, cost, {"repair": result.to_dict()}
        )
    if decision.strategy == "rollback":
        rollback_round = setup.join_round(target) - 1

        def rollback_progress(round_index: int, participants: tuple[str, ...]) -> None:
            emitter.emit(
                "rollback.round",
                {
                    "round": round_index,
                    "last_round": setup.rounds,
                    "rollback_round": rollback_round,
                    "clients": list(participants),
                },
            )

        return rollback_and_continue(
            target,
            setup,
            checkpoint_dir=ctx.checkpoint_dir,
            model_factory=ctx.model_factory,
            on_round_start=rollback_progress,
        )
    if decision.strategy == "retrain":
        # Identical to the deterministic retrain computed for verification; reused, with its cost.
        return _copy(reference, "retrain", reused_verification_reference=True)
    raise ValueError(f"unknown strategy {decision.strategy!r}")


def run_ladder(
    ctx: UnlearningContext,
    *,
    reference: UnlearnedModel,
    evaluator: Evaluator,
    policy: FedErasePolicyFile,
    profiles: ResourceProfiles,
    urgency: Urgency,
    emitter: EventEmitter,
    versions_dir: Path,
    relative_to: Path | None = None,
) -> LadderResult:
    """Walk the ladder until a version passes verification or the policy stops.

    Args:
        ctx: The trained original federation and its artefacts.
        reference: The retrained reference (``retrain_without``) used for verification.
        evaluator: Measures a model on the evaluation harness (target + test data).
        policy: Policy, FedErase, repair and verification settings.
        profiles: Simulated resource profiles of the hospitals.
        urgency: Urgency of the request.
        emitter: Receives every progress event.
        versions_dir: Where new model versions are checkpointed.
        relative_to: Checkpoint paths are recorded relative to this directory.
    """

    def rel(path: Path) -> str:
        if relative_to is not None and path.is_relative_to(relative_to):
            path = path.relative_to(relative_to)
        return path.as_posix()

    final = load_checkpoint(ctx.final_checkpoint)
    original_model = ctx.model_factory()
    original_model.load_state_dict(final.state_dict)
    versions = [
        ModelVersion(
            0,
            "original",
            None,
            "active",
            final.state_sha256,
            rel(ctx.final_checkpoint),
            utc_now().isoformat(),
        )
    ]
    original_eval = evaluator(original_model, ctx.setup.normalization)
    reference_eval = evaluator(reference.model, reference.normalization)
    original_distance = parameter_distance(original_eval.state, reference_eval.state)
    emitter.emit(
        "verify.baseline",
        {
            "original": original_eval.to_dict(),
            "reference": reference_eval.to_dict(),
            "original_distance": original_distance,
            "thresholds": policy.verification.model_dump(mode="json"),
        },
    )
    probe = DistanceProbe(reference_eval.state, original_distance)
    remaining = ctx.remaining_ids
    conds = conditions(profiles, remaining)
    per_model = model_bytes(final.state_dict)

    attempts: list[Attempt] = []
    attempted: list[Strategy] = []
    models: dict[int, UnlearnedModel] = {}
    last_failed: tuple[str, ...] | None = None
    previous: UnlearnedModel | None = None
    promoted: int | None = None
    final_decision: PolicyDecision | None = None  # set when the ladder is exhausted
    while True:
        decision = decide(
            conds,
            urgency,
            policy.policy,
            attempted=attempted,
            last_failed=last_failed,
            rollback_available=ctx.rollback_available,
        )
        if attempted:
            emitter.emit(
                "escalation.triggered",
                {
                    "from": attempted[-1],
                    "to": decision.strategy,
                    "failed_checks": list(last_failed or ()),
                    "reason_codes": list(decision.reason_codes),
                },
            )
        if decision.strategy is None:
            final_decision = decision
            break
        index = len(attempts) + 1
        emitter.emit(
            "policy.decided",
            {"attempt": index, **decision.to_dict(), "conditions": conds.to_dict()},
        )
        result = _run_rung(
            decision,
            ctx,
            policy=policy,
            reference=reference,
            previous=previous,
            emitter=emitter,
            probe=probe,
        )
        parent = versions[-1].version if decision.strategy == "extra_repair" else 0
        number = len(versions)
        info = save_checkpoint(
            versions_dir,
            f"v{number}_{decision.strategy}",
            result.model.state_dict(),
            {
                "run_id": ctx.run_id,
                "version": number,
                "strategy": decision.strategy,
                "parent": parent,
                "target": ctx.target,
            },
        )
        version = ModelVersion(
            number, decision.strategy, parent, "rejected", info.state_sha256,
            rel(info.metadata_path), utc_now().isoformat(),
        )  # fmt: skip
        versions.append(version)
        models[number] = result
        emitter.emit(
            "model.version_created",
            {
                "version": number,
                "strategy": decision.strategy,
                "parent": parent,
                "state_sha256": info.state_sha256,
                "status": "candidate",
            },
        )
        verification = verify(
            evaluator(result.model, result.normalization),
            reference_eval,
            original_distance=original_distance,
            thresholds=policy.verification,
        )
        emitter.emit(
            "verify.metrics",
            {
                "attempt": index,
                "version": number,
                "strategy": decision.strategy,
                **verification.to_dict(),
            },
        )
        upload = per_model // 2 if decision.compress else per_model
        attempts.append(
            Attempt(
                index=index,
                decision=decision,
                version=number,
                cost=result.cost,
                simulated_network_seconds=result.cost.rounds
                * round_network_seconds(
                    profiles.hospitals, remaining, download=per_model, upload=upload
                ),
                verification=verification,
                details=result.details,
            )
        )
        attempted.append(decision.strategy)
        if verification.passed:
            for older in versions[:-1]:
                if older.status == "active":
                    older.status = "superseded"
            version.status = "active"
            promoted = number
            break
        last_failed = verification.failed
        previous = result
    return LadderResult(
        attempts=tuple(attempts),
        versions=tuple(versions),
        promoted=promoted,
        final_decision=final_decision,
        original=original_eval,
        reference=reference_eval,
        original_distance=original_distance,
        models=models,
    )
