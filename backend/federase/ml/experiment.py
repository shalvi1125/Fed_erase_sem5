"""Run a configured experiment (centralized baseline or FedAvg) and write its record.

Every run writes ``<experiments_dir>/results/<run_id>/results.json`` with the
config and its hash, seed, git commit, device, timings and metrics, and
checkpoints (weights + metadata + SHA-256) under ``<checkpoints_dir>/<run_id>/``.
Both kinds start from identical initial weights for the same seed, and both
report the final model's accuracy on the official test split, which is used for
nothing else.
"""

import time
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import numpy as np
import torch
from torch import nn

from federase.core.config import CoreSettings, ExperimentConfig
from federase.core.logging import experiment_context, get_logger
from federase.core.provenance import git_state, runtime_environment, utc_now, write_json
from federase.core.seeding import derive_seed, seed_everything
from federase.ml.datasets.medmnist_loader import (
    ChannelMoments,
    MedMNISTData,
    Normalization,
    load_medmnist,
    select_indices,
)
from federase.ml.datasets.partitioning import (
    iid_partition,
    partition_metadata,
    save_partition_metadata,
)
from federase.ml.federated.fedavg import SimulatedClient, UpdateTracker, run_fedavg
from federase.ml.models.cnn import build_model, count_parameters
from federase.ml.training.checkpoint import save_checkpoint
from federase.ml.training.evaluator import evaluate
from federase.ml.training.trainer import build_optimizer, train_one_epoch

__all__ = ["RESULTS_SCHEMA_VERSION", "RunOutcome", "resolve_device", "run_experiment"]

RESULTS_SCHEMA_VERSION: Final = 1
_LABELING_NOTE: Final = (
    "Hospitals are seeded partitions of a public, de-identified MedMNIST dataset; "
    "they are simulated clients, not real institutions."
)

_log = get_logger("federase.ml.experiment")


@dataclass(frozen=True)
class RunOutcome:
    """Where a run's record was written, and the record itself."""

    run_id: str
    results_path: Path
    results: dict[str, Any]


def resolve_device(choice: str) -> torch.device:
    """``auto`` picks CUDA when available, else CPU; ``cuda`` fails if it is unavailable."""
    if choice == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("runtime.device is 'cuda' but CUDA is not available")
    if choice == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    return torch.device(choice)


def _relative(path: Path, root: Path) -> str:
    return (path.relative_to(root) if path.is_relative_to(root) else path).as_posix()


def _run_centralized(
    model: nn.Module,
    data: MedMNISTData,
    train_indices: np.ndarray,
    config: ExperimentConfig,
    device: torch.device,
) -> tuple[dict[str, Any], Normalization]:
    train = data.train.subset(train_indices)
    normalization = ChannelMoments.from_images(train.images).normalization()
    optimizer = build_optimizer(model, config.training)
    generator = torch.Generator().manual_seed(derive_seed(config.seed, "centralized"))
    epochs: list[dict[str, Any]] = []
    for epoch in range(1, config.training.epochs + 1):
        step_started = time.perf_counter()
        metrics = train_one_epoch(
            model,
            train,
            optimizer,
            epoch=epoch,
            batch_size=config.training.batch_size,
            normalization=normalization,
            device=device,
            generator=generator,
            augment=config.dataset.augment,
        )
        val = evaluate(
            model,
            data.val,
            num_classes=data.num_classes,
            normalization=normalization,
            device=device,
            batch_size=config.runtime.eval_batch_size,
        )
        # Same meaning as a FedAvg round's "seconds": wall time of the step incl. validation.
        seconds = time.perf_counter() - step_started
        epochs.append(
            {
                "epoch": epoch,
                "train_loss": metrics.loss,
                "train_accuracy": metrics.accuracy,
                "train_seconds": metrics.seconds,
                "val": val.to_dict(),
                "seconds": seconds,
            }
        )
        _log.info(
            "centralized.epoch",
            epoch=epoch,
            epochs=config.training.epochs,
            train_loss=round(metrics.loss, 4),
            val_accuracy=round(val.accuracy, 4),
            seconds=round(seconds, 2),
        )
    section = {
        "train_samples": len(train),
        "epochs": epochs,
        "loop_seconds": sum(epoch["seconds"] for epoch in epochs),
    }
    return section, normalization


def _run_fedavg(
    model: nn.Module,
    data: MedMNISTData,
    train_indices: np.ndarray,
    config: ExperimentConfig,
    device: torch.device,
    *,
    run_id: str,
    run_dir: Path,
    checkpoint_dir: Path,
    root: Path,
    tracker: UpdateTracker | None,
) -> tuple[dict[str, Any], Normalization]:
    federation = config.federation
    if federation is None:  # unreachable: ExperimentConfig requires it for fedavg
        raise ValueError("fedavg config without a federation section")
    partition_seed = derive_seed(config.seed, "partition")
    partitions = iid_partition(train_indices, federation.num_clients, partition_seed)
    metadata = partition_metadata(
        partitions,
        data.train.labels.numpy(),
        data.num_classes,
        seed=partition_seed,
        index_space=f"{data.name}/train (official split indices)",
    )
    save_partition_metadata(metadata, run_dir / "partition.json")
    clients = [SimulatedClient(cid, data.train.subset(idx)) for cid, idx in partitions.items()]
    # Exact train-set statistics from per-client moments: no images leave a client.
    normalization = ChannelMoments.combine(c.channel_moments() for c in clients).normalization()
    rounds = run_fedavg(
        model,
        clients,
        rounds=federation.rounds,
        training=config.training,
        normalization=normalization,
        device=device,
        augment=config.dataset.augment,
        seed=config.seed,
        val=data.val,
        num_classes=data.num_classes,
        eval_batch_size=config.runtime.eval_batch_size,
        checkpoint_dir=checkpoint_dir,
        checkpoint_metadata={"run_id": run_id, "config_hash": config.config_hash()},
        tracker=tracker,
    )
    section = {
        "partition": {
            "path": _relative(run_dir / "partition.json", root),
            "partition_sha256": metadata["partition_sha256"],
            "clients": {
                cid: {"num_samples": meta["num_samples"]}
                for cid, meta in metadata["clients"].items()
            },
        },
        "rounds": [result.to_dict(relative_to=root) for result in rounds],
        "loop_seconds": sum(result.seconds for result in rounds),
    }
    return section, normalization


def run_experiment(
    config: ExperimentConfig,
    settings: CoreSettings,
    *,
    config_path: Path | None = None,
    tracker: UpdateTracker | None = None,
) -> RunOutcome:
    """Run ``config`` end to end and write its ``results.json``.

    Args:
        config: A validated experiment config (``kind`` selects the procedure).
        settings: Directories for data, results and checkpoints.
        config_path: The YAML file the config came from, recorded for provenance.
        tracker: FedAvg only: receives every client update before aggregation.

    Returns:
        The run id, the results path and the results record.
    """
    started_at = utc_now()
    clock = time.perf_counter()
    root = settings.project_root
    run_id = f"{started_at:%Y%m%dT%H%M%SZ}_{config.name}"
    run_dir = settings.experiments_dir / "results" / run_id
    checkpoint_dir = settings.checkpoints_dir / run_id
    git = git_state(root)
    run_dir.mkdir(parents=True, exist_ok=False)
    results: dict[str, Any] = {
        "results_schema_version": RESULTS_SCHEMA_VERSION,
        "run_id": run_id,
        "kind": config.kind,
        "status": "running",
        "started_at": started_at.isoformat(),
        "seed": config.seed,
        "config_hash": config.config_hash(),
        "config_file": _relative(config_path.resolve(), root) if config_path else None,
        "config": config.model_dump(mode="json"),
        "git": git,
        "labeling_note": _LABELING_NOTE,
    }
    results_path = run_dir / "results.json"
    with experiment_context(run_id, kind=config.kind):
        try:
            seed_everything(config.seed)
            device = resolve_device(config.runtime.device)
            results["environment"] = runtime_environment(device)
            _log.info("experiment.start", device=str(device), config_hash=results["config_hash"])
            data = load_medmnist(
                config.dataset.name,
                settings.data_dir / "medmnist",
                image_size=config.dataset.image_size,
            )
            subsample_seed = derive_seed(config.seed, "subsample")
            train_indices = select_indices(
                len(data.train), config.dataset.max_train_samples, subsample_seed
            )
            torch.manual_seed(derive_seed(config.seed, "model_init"))
            model = build_model(config.model, data.in_channels, data.num_classes).to(device)
            if config.kind == "centralized":
                section, normalization = _run_centralized(
                    model, data, train_indices, config, device
                )
            else:
                section, normalization = _run_fedavg(
                    model,
                    data,
                    train_indices,
                    config,
                    device,
                    run_id=run_id,
                    run_dir=run_dir,
                    checkpoint_dir=checkpoint_dir,
                    root=root,
                    tracker=tracker,
                )
            test = evaluate(
                model,
                data.test,
                num_classes=data.num_classes,
                normalization=normalization,
                device=device,
                batch_size=config.runtime.eval_batch_size,
            )
            final = save_checkpoint(
                checkpoint_dir,
                "final",
                model.state_dict(),
                {"run_id": run_id, "config_hash": results["config_hash"], "test": test.to_dict()},
            )
            results["dataset"] = {
                "name": data.name,
                "source_file": _relative(data.source_file, root),
                "source_sha256": data.source_sha256,
                "class_names": list(data.class_names),
                "split_sizes": {
                    "train_official": len(data.train),
                    "train_used": int(train_indices.size),
                    "val": len(data.val),
                    "test": len(data.test),
                },
                "train_subsample_seed": subsample_seed
                if config.dataset.max_train_samples
                else None,
                "normalization": {"mean": normalization.mean, "std": normalization.std},
            }
            results["model"] = {"name": config.model.name, "parameters": count_parameters(model)}
            results["metrics"] = {config.kind: section, "test": test.to_dict()}
            results["checkpoints"] = {
                "final": {
                    "path": _relative(final.metadata_path, root),
                    "weights_sha256": final.weights_sha256,
                }
            }
            results["status"] = "completed"
        except BaseException as exc:
            results["status"] = "failed"
            results["error"] = type(exc).__name__
            raise
        finally:
            results["finished_at"] = utc_now().isoformat()
            results["duration_seconds"] = time.perf_counter() - clock
            write_json(results_path, results)
            _log.info(
                "experiment.end",
                status=results["status"],
                duration_seconds=round(results["duration_seconds"], 2),
                results=_relative(results_path, root),
            )
    return RunOutcome(run_id, results_path, results)
