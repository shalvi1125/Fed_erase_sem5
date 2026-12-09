"""``unlearn`` jobs: carry out an approved deletion request with the escalation ladder.

The original federation is rebuilt from its training job (config + stored
artefacts, hash-checked), a retrained reference is computed for verification,
and the Prompt 3 ladder runs with events streamed to the job. Every new version
is registered; the passing one (if any) is promoted, the previous active model
is kept as superseded, and only then are the target hospital's stored deltas
erased. Unlearning is approximate: the result records measured forgetting,
utility, distance to the retrained reference and cost, not a proof.
"""

import uuid
from typing import Any

from sqlalchemy import select

from federase.core.config import CoreSettings
from federase.core.security import utc_now
from federase.db.audit import append_audit
from federase.db.contributions import DbContributionRepository, erase_deltas
from federase.db.models import DeletionRequest, Hospital, Job, ModelVersionRow
from federase.db.session import SessionFactory, transaction
from federase.jobs.events import DbEventEmitter
from federase.jobs.training import MAX_RECONSTRUCTION_ERROR, load_training_config, promote
from federase.ml.experiment import recorded_run
from federase.ml.federated.fedavg import FedAvgSetup
from federase.ml.unlearning.baselines import retrain_without
from federase.ml.unlearning.orchestrator import LadderResult, run_ladder
from federase.ml.unlearning.runner import (
    NOT_PROVEN,
    load_original,
    load_unlearning_inputs,
    save_unlearned,
)

__all__ = ["run_unlearn_job"]


def _summary(ladder: LadderResult) -> dict[str, Any]:
    """Compact, JSON-ready outcome for the deletion request."""
    data = ladder.to_dict()
    return {
        "outcome": data["outcome"],
        "promoted_version": data["promoted_version"],
        "attempts": [
            {
                "attempt": a["attempt"],
                "strategy": a["strategy"],
                "version": a["version"],
                "passed": a["verification"]["passed"],
                "failed_checks": a["verification"]["failed"],
                "metrics": a["verification"]["metrics"],
                "distance_ratio": a["verification"]["distance_ratio"],
                "cost": a["cost"],
            }
            for a in data["attempts"]
        ],
        "original": data["original"],
        "reference": data["reference"],
        "total_cost": data["total_cost"],
        "not_proven": NOT_PROVEN,
    }


def _target_record(setup: FedAvgSetup, slug: str) -> dict[str, Any]:
    """Who is removed, from which round, with how many training samples (for the report)."""
    client = next(c for c in setup.clients if c.client_id == slug)
    return {
        "client_id": slug,
        "join_round": setup.join_round(slug),
        "train_samples": client.num_samples,
    }


def _set_running(factory: SessionFactory, request_id: uuid.UUID, job_id: uuid.UUID) -> None:
    with transaction(factory) as session:
        request = session.get(DeletionRequest, request_id, with_for_update=True)
        if request is None or request.status != "approved":
            raise ValueError("deletion request is not approved")
        request.status = "running"
        append_audit(
            session,
            "deletion.running",
            tenant_id=request.hospital_id,
            target_type="deletion_request",
            target_id=request.id,
            payload={"job_id": str(job_id)},
        )


def run_unlearn_job(
    settings: CoreSettings, factory: SessionFactory, job_id: uuid.UUID, emitter: DbEventEmitter
) -> dict[str, Any]:
    """Run the ladder for the job's deletion request; promote and erase on a pass."""
    with factory() as session:
        job = session.get(Job, job_id)
        if job is None or job.training_job_id is None or job.hospital_id is None:
            raise ValueError(f"job {job_id} is not a valid unlearn job")
        request_id = uuid.UUID(str(job.params["deletion_request_id"]))
        training = session.get(Job, job.training_job_id)
        target = session.get(Hospital, job.hospital_id)
        if training is None or training.result is None or target is None:
            raise ValueError("the training job has no stored result")
        training_result = dict(training.result)
        training_params = dict(training.params)
        training_id, hospital_id, slug = training.id, target.id, target.slug
        hospitals = {row.slug: row.id for row in session.scalars(select(Hospital))}
    _set_running(factory, request_id, job_id)

    path, config = load_training_config(settings, str(training_params["config"]))
    if config.unlearning is None:  # unreachable: load_training_config checks it
        raise ValueError("config has no unlearning section")
    inputs = load_unlearning_inputs(config.unlearning, settings)
    if inputs is None:
        raise ValueError("the config names no policy_file/resources_file")
    policy, profiles, inputs_record = inputs
    with recorded_run(config, settings, config_path=path, procedure="platform_unlearning") as run:
        run.results["platform"] = {
            "job_id": str(job_id),
            "deletion_request_id": str(request_id),
            "training_job_id": str(training_id),
            "target": slug,
        }
        run.results["unlearning_inputs"] = inputs_record
        repository = DbContributionRepository(
            factory,
            training_job_id=training_id,
            hospital_ids=hospitals,
            root=settings.resolve(training_result["contributions_root"]),
        )
        original = load_original(
            config,
            settings,
            run,
            original_dir=settings.resolve(training_result["original_dir"]),
            repository=repository,
            target=slug,
            exclude=training_result.get("excluded", []),
        )
        if original.reconstruction_error > MAX_RECONSTRUCTION_ERROR:
            raise ValueError("stored contributions no longer reconstruct the trained model")
        ctx = original.context(run.run_id)
        run.results["target"] = _target_record(ctx.setup, slug)

        def reference_progress(round_index: int, participants: tuple[str, ...]) -> None:
            emitter.emit(
                "reference.round",
                {
                    "round": round_index,
                    "last_round": ctx.setup.rounds,
                    "clients": list(participants),
                },
            )

        reference = retrain_without(
            ctx.target,
            ctx.setup,
            initial_checkpoint=original.original_dir / "round_000.json",
            model_factory=ctx.model_factory,
            on_round_start=reference_progress,
        )
        emitter.emit(
            "reference.ready",
            {
                "method": "retrain",
                "clients": list(reference.details["clients"]),
                "cost": reference.cost.to_dict(),
            },
        )
        save_unlearned(run, reference, ctx.target)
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
        run.results["reference"] = {"method": "retrain", "cost": reference.cost.to_dict()}
        run.results["ladder"] = ladder.to_dict()
        run.results["canary_metrics"] = original.canary_target
        run.results["not_proven"] = NOT_PROVEN
        run_id, results_path = run.run_id, run.rel(run.results_path)

    summary = {
        **_summary(ladder),
        "run_id": run_id,
        "results": results_path,
        "reference_cost": reference.cost.to_dict(),
        "original_distance": ladder.original_distance,
    }
    summary["canary_metrics"] = (
        "measured (target carries the canaries)"
        if original.canary_target
        else "not applicable (canaries were planted on another hospital)"
    )
    accuracy = {a.version: a.verification.metrics.test_accuracy for a in ladder.attempts}
    with transaction(factory) as session:
        for version in ladder.versions[1:]:
            row = ModelVersionRow(
                training_job_id=training_id,
                version=version.version,
                strategy=version.strategy,
                parent_version=version.parent,
                status="rejected",
                state_sha256=version.state_sha256,
                checkpoint=version.checkpoint,
                test_accuracy=accuracy.get(version.version),
                created_by_job_id=job_id,
                deletion_request_id=request_id,
            )
            if version.version == ladder.promoted:
                promote(session, row, actor_job=job_id)
            else:
                session.add(row)
            session.flush()
            append_audit(
                session,
                "model.version_created",
                tenant_id=hospital_id,
                target_type="model_version",
                target_id=row.id,
                payload={
                    "version": version.version,
                    "strategy": version.strategy,
                    "status": row.status,
                    "state_sha256": version.state_sha256,
                },
            )
    erasure = None
    if ladder.promoted is not None:
        erasure = erase_deltas(
            factory,
            hospital_id=hospital_id,
            deletion_request_id=request_id,
            root_of=lambda run_id: settings.checkpoints_dir / run_id / "contributions",
        )
        summary["delta_erasure"] = erasure
    with transaction(factory) as session:
        request = session.get(DeletionRequest, request_id, with_for_update=True)
        if request is None:  # unreachable: foreign key
            raise ValueError("deletion request vanished")
        request.status = "completed" if ladder.promoted is not None else "failed"
        request.completed_at = utc_now()
        request.result = summary
        if erasure is not None:
            append_audit(
                session,
                "contributions.deleted",
                tenant_id=hospital_id,
                target_type="deletion_request",
                target_id=request_id,
                payload=erasure,
            )
        append_audit(
            session,
            f"deletion.{request.status}",
            tenant_id=hospital_id,
            target_type="deletion_request",
            target_id=request_id,
            payload={"outcome": summary["outcome"], "promoted_version": ladder.promoted},
        )
    return summary
