"""``fl_training`` jobs: tracked FedAvg training of the platform's global model.

Runs the Prompt 1-3 training code with contributions stored in PostgreSQL (deltas
on disk), streams round/client progress as job events, and registers the trained
model as version 0 of a new lineage, which becomes the active model. Hospitals
with a completed deletion are left out of every new training run.
"""

import time
import uuid
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import numpy as np
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from federase.core.config import (
    CoreSettings,
    ExperimentConfig,
    hospital_ids,
    load_experiment_config,
)
from federase.db.audit import append_audit
from federase.db.contributions import DbContributionRepository
from federase.db.models import DeletionRequest, Hospital, Job, ModelVersionRow
from federase.db.session import SessionFactory, transaction
from federase.jobs.events import DbEventEmitter
from federase.ml.experiment import Federation, TrainingData, recorded_run
from federase.ml.federated.fedavg import ClientUpdate, RoundSummary
from federase.ml.training.checkpoint import load_checkpoint
from federase.ml.training.evaluator import evaluate
from federase.ml.unlearning.baselines import communication_bytes, model_bytes
from federase.ml.unlearning.runner import train_original

__all__ = [
    "dataset_events",
    "list_training_configs",
    "load_training_config",
    "promote",
    "run_training_job",
]

MAX_RECONSTRUCTION_ERROR = 1e-3


def load_training_config(settings: CoreSettings, name: str) -> tuple[Path, ExperimentConfig]:
    """Load ``experiments/configs/<name>``: a ``fedavg`` config with an unlearning section.

    Raises:
        ValueError: If the file is outside experiments/configs, missing or unsuitable.
    """
    base = (settings.experiments_dir / "configs").resolve()
    path = (base / name).resolve()
    if not path.is_relative_to(base) or not path.is_file():
        raise ValueError(f"no config {name!r} under experiments/configs")
    config = load_experiment_config(path)
    if config.kind != "fedavg" or config.unlearning is None or config.federation is None:
        raise ValueError("training jobs need a kind 'fedavg' config with an unlearning section")
    return path, config


def list_training_configs(settings: CoreSettings) -> list[tuple[str, ExperimentConfig]]:
    """Every config file directly under experiments/configs that a training job accepts.

    Returns:
        ``(file name, config)`` pairs sorted by file name; the file name is what
        :func:`load_training_config` (and ``POST /jobs/training``) takes.
    """
    found: list[tuple[str, ExperimentConfig]] = []
    for path in sorted((settings.experiments_dir / "configs").glob("*")):
        if path.suffix not in (".yaml", ".yml") or not path.is_file():
            continue
        try:
            _, config = load_training_config(settings, path.name)
        except ValueError:  # ConfigError included: not a training config
            continue
        found.append((path.name, config))
    return found


def dataset_events(
    config: ExperimentConfig, prepared: TrainingData, federation: Federation
) -> tuple[dict[str, Any], list[tuple[str, dict[str, Any]]]]:
    """Payloads of ``fl.dataset`` and of one ``fl.client_ready`` per hospital.

    ``fl.dataset`` holds only federation-wide facts (dataset, split sizes, summed class
    counts, training settings); each hospital's own size and class mix goes into its
    ``fl.client_ready``, which is visible only to that hospital and platform roles.
    Counts are of the data as trained (canaries included).
    """
    data = prepared.data
    setup = federation.setup
    total = np.zeros(data.num_classes, dtype=np.int64)
    clients: list[tuple[str, dict[str, Any]]] = []
    for client in setup.clients:
        counts = np.bincount(client.data.labels.numpy(), minlength=data.num_classes)
        total += counts
        validation = federation.client_val.get(client.client_id)
        clients.append(
            (
                client.client_id,
                {
                    "client_id": client.client_id,
                    "num_samples": client.num_samples,
                    "class_counts": [int(c) for c in counts],
                    "join_round": int(setup.join_rounds.get(client.client_id, 1)),
                    "val_samples": None if validation is None else len(validation),
                },
            )
        )
    dataset = {
        "name": data.name,
        "class_names": list(data.class_names),
        "channels": data.in_channels,
        "image_size": int(data.train.images.shape[-1]),
        "train_samples": int(total.sum()),
        "val_samples": len(setup.val),
        "test_samples": len(data.test),
        "class_counts": [int(c) for c in total],
        "hospitals": len(setup.clients),
        "rounds": setup.rounds,
        "local_epochs": setup.training.epochs,
        "batch_size": setup.training.batch_size,
        "learning_rate": setup.training.learning_rate,
        "optimizer": setup.training.optimizer,
        "model": config.model.name,
    }
    return dataset, clients


class _Progress:
    """Turns FedAvg callbacks into job events (client metrics only to their hospital)."""

    def __init__(
        self,
        emitter: DbEventEmitter,
        hospitals: Mapping[str, uuid.UUID],
        config: ExperimentConfig,
    ) -> None:
        self._emitter = emitter
        self._hospitals = hospitals
        self._config = config

    def on_prepared(self, prepared: TrainingData, federation: Federation) -> None:
        dataset, clients = dataset_events(self._config, prepared, federation)
        self._emitter.record("fl.dataset", dataset)
        for client_id, payload in clients:
            self._emitter.record("fl.client_ready", payload, hospital_id=self._hospitals[client_id])

    def on_round_start(self, round_index: int, participants: tuple[str, ...]) -> None:
        self._emitter.record(
            "fl.round_started", {"round": round_index, "participants": list(participants)}
        )

    def on_client_update(self, update: ClientUpdate) -> None:
        self._emitter.record(
            "fl.client_update",
            {"round": update.round_index, **update.metrics()},
            hospital_id=self._hospitals[update.client_id],
        )

    def on_round_end(self, summary: RoundSummary) -> None:
        self._emitter.record(
            "fl.round_aggregated",
            {
                "round": summary.round_index,
                "participants": sorted(summary.weights),
                "val_accuracy": summary.val_accuracy,
                "global_state_sha256": None
                if summary.checkpoint_after is None
                else summary.checkpoint_after.state_sha256,
            },
        )


def promote(session: Session, version: ModelVersionRow, *, actor_job: uuid.UUID) -> None:
    """Make ``version`` the single active model; the previous one becomes superseded."""
    previous = session.scalars(
        select(ModelVersionRow).where(ModelVersionRow.status == "active").with_for_update()
    ).all()
    session.execute(
        update(ModelVersionRow)
        .where(ModelVersionRow.status == "active")
        .values(status="superseded")
    )
    session.flush()
    version.status = "active"
    session.add(version)
    session.flush()
    append_audit(
        session,
        "model.promoted",
        target_type="model_version",
        target_id=version.id,
        payload={
            "training_job_id": str(version.training_job_id),
            "version": version.version,
            "strategy": version.strategy,
            "state_sha256": version.state_sha256,
            "superseded": [str(row.id) for row in previous],
            "job_id": str(actor_job),
        },
    )


def run_training_job(
    settings: CoreSettings, factory: SessionFactory, job_id: uuid.UUID, emitter: DbEventEmitter
) -> dict[str, Any]:
    """Train, register version 0 and promote it. Returns the job's result record."""
    with factory() as session:
        job = session.get(Job, job_id)
        if job is None:
            raise ValueError(f"job {job_id} not found")
        params = dict(job.params)
        hospitals = {row.slug: row.id for row in session.scalars(select(Hospital))}
        excluded = sorted(
            session.scalars(
                select(Hospital.slug)
                .join(DeletionRequest, DeletionRequest.hospital_id == Hospital.id)
                .where(DeletionRequest.status == "completed")
            ).all()
        )
    path, config = load_training_config(settings, str(params["config"]))
    if config.federation is None:  # unreachable: checked by load_training_config
        raise ValueError("config has no federation section")
    clients = hospital_ids(config.federation.num_clients)
    missing = [c for c in clients if c not in hospitals]
    if missing:
        raise ValueError(f"no hospital registered for federation clients {missing}")
    excluded = [c for c in excluded if c in clients]
    if len(clients) - len(excluded) < 2:
        raise ValueError("fewer than two hospitals remain eligible for training")

    with recorded_run(config, settings, config_path=path, procedure="platform_training") as run:
        run.results["platform"] = {"job_id": str(job_id), "excluded_hospitals": excluded}
        repository = DbContributionRepository(
            factory,
            training_job_id=job_id,
            hospital_ids=hospitals,
            root=run.checkpoint_dir / "contributions",
        )
        progress = _Progress(emitter, hospitals, config)
        started = time.perf_counter()
        original = train_original(
            config,
            settings,
            run,
            repository=repository,
            observer=progress,
            on_round_start=progress.on_round_start,
            on_prepared=progress.on_prepared,
            exclude=excluded,
        )
        emitter.record(
            "fl.reconstruction_checked",
            {
                "records": len(original.records),
                "max_abs_error": original.reconstruction_error,
                "tolerance": MAX_RECONSTRUCTION_ERROR,
                "passed": original.reconstruction_error <= MAX_RECONSTRUCTION_ERROR,
            },
        )
        if original.reconstruction_error > MAX_RECONSTRUCTION_ERROR:
            raise ValueError("stored contributions do not reconstruct the trained model")
        wall_seconds = time.perf_counter() - started
        stored = sum(f.stat().st_size for f in run.checkpoint_dir.rglob("*") if f.is_file())
        test = evaluate(
            original.model,
            original.prepared.data.test,
            num_classes=original.prepared.data.num_classes,
            normalization=original.setup.normalization,
            device=original.device,
            batch_size=config.runtime.eval_batch_size,
        )
        run.results["platform"]["test_accuracy"] = test.accuracy
        run.results["platform"]["reconstruction_max_abs_error"] = original.reconstruction_error
        run_id, results_path = run.run_id, run.rel(run.results_path)
        original_dir, contributions = run.rel(original.original_dir), run.rel(repository.root)
    final = load_checkpoint(original.original_dir / f"round_{original.setup.rounds:03d}.json")
    result: dict[str, Any] = {
        "run_id": run_id,
        "results": results_path,
        "original_dir": original_dir,
        "contributions_root": contributions,
        "dataset": config.dataset.name,
        "participants": [c.client_id for c in original.setup.clients],
        "excluded": excluded,
        "rounds": original.setup.rounds,
        "test_accuracy": test.accuracy,
        "reconstruction_max_abs_error": original.reconstruction_error,
        "model_version": 0,
        # Measured cost of the original training (comparison with unlearning and retrain);
        # storage = per-round checkpoints + stored client deltas that make unlearning possible.
        "cost": {
            "wall_seconds": wall_seconds,
            "rounds": original.setup.rounds,
            "bytes_communicated": communication_bytes(
                original.setup, 1, model_bytes(final.state_dict)
            ),
            "storage_bytes": stored,
        },
    }
    with transaction(factory) as session:
        version = ModelVersionRow(
            training_job_id=job_id,
            version=0,
            strategy="fedavg",
            parent_version=None,
            status="superseded",  # set to active by promote()
            state_sha256=final.state_sha256,
            checkpoint=f"{original_dir}/round_{original.setup.rounds:03d}.json",
            test_accuracy=test.accuracy,
            created_by_job_id=job_id,
        )
        append_audit(
            session,
            "model.version_created",
            target_type="job",
            target_id=job_id,
            payload={"version": 0, "strategy": "fedavg", "state_sha256": final.state_sha256},
        )
        promote(session, version, actor_job=job_id)
        emitter.record(
            "model.version_created",
            {
                "version": 0,
                "strategy": "fedavg",
                "parent": None,
                "state_sha256": final.state_sha256,
                "status": "active",
                "test_accuracy": test.accuracy,
            },
            session=session,
        )
    return result
