"""Run a configured experiment (centralized baseline or FedAvg) and write its record.

Every run writes ``<experiments_dir>/results/<run_id>/results.json`` with the
config and its hash, seed, git commit, device, timings and metrics, and
checkpoints (weights + metadata + SHA-256) under ``<checkpoints_dir>/<run_id>/``.
Both kinds start from identical initial weights for the same seed, and both
report the final model's accuracy on the official test split, which is used for
nothing else. The building blocks (:func:`recorded_run`, :func:`build_federation`,
...) are shared with ``federase.ml.unlearning.runner``.
"""

import time
from collections.abc import Callable, Iterator
from contextlib import contextmanager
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
from federase.ml.datasets.canary import CANARY_RULE, plant_canaries
from federase.ml.datasets.medmnist_loader import (
    ChannelMoments,
    MedMNISTData,
    Normalization,
    Split,
    load_medmnist,
    select_indices,
)
from federase.ml.datasets.partitioning import (
    class_share_partition,
    dirichlet_partition,
    iid_partition,
    indices_sha256,
    partition_metadata,
    preset_partition,
    save_partition_metadata,
)
from federase.ml.federated.fedavg import (
    FedAvgSetup,
    SimulatedClient,
    founding_normalization,
    run_fedavg,
)
from federase.ml.models.cnn import build_model, count_parameters
from federase.ml.training.checkpoint import save_checkpoint
from federase.ml.training.evaluator import evaluate
from federase.ml.training.trainer import build_optimizer, train_one_epoch

__all__ = [
    "RESULTS_SCHEMA_VERSION",
    "Federation",
    "RunOutcome",
    "RunRecord",
    "TrainingData",
    "build_federation",
    "dataset_record",
    "initial_model",
    "load_training_data",
    "model_factory",
    "partition_record",
    "recorded_run",
    "resolve_device",
    "run_experiment",
]

RESULTS_SCHEMA_VERSION: Final = 2
_LABELING_NOTE: Final = (
    "Hospitals are seeded partitions of a public, de-identified MedMNIST dataset; "
    "they are simulated clients, not real institutions."
)
_CANARY_NOTE: Final = (
    "Evaluation technique: synthetic canaries were planted in the target hospital's "
    "training samples so that forgetting can be measured. They are not part of "
    "MedMNIST or of any real hospital's data."
)

_log = get_logger("federase.ml.experiment")


@dataclass(frozen=True)
class RunOutcome:
    """Where a run's record was written, and the record itself."""

    run_id: str
    results_path: Path
    results: dict[str, Any]


@dataclass(frozen=True)
class RunRecord:
    """An in-progress run: its id, directories and (mutable) results record."""

    run_id: str
    run_dir: Path
    checkpoint_dir: Path
    root: Path
    results: dict[str, Any]

    @property
    def results_path(self) -> Path:
        """Where ``results.json`` is written."""
        return self.run_dir / "results.json"

    def rel(self, path: Path) -> str:
        """``path`` relative to the project root (POSIX), if it is inside it."""
        return (path.relative_to(self.root) if path.is_relative_to(self.root) else path).as_posix()


def resolve_device(choice: str) -> torch.device:
    """``auto`` picks CUDA when available, else CPU; ``cuda`` fails if it is unavailable."""
    if choice == "cuda" and not torch.cuda.is_available():
        raise RuntimeError("runtime.device is 'cuda' but CUDA is not available")
    if choice == "auto":
        return torch.device("cuda" if torch.cuda.is_available() else "cpu")
    return torch.device(choice)


@contextmanager
def recorded_run(
    config: ExperimentConfig,
    settings: CoreSettings,
    *,
    config_path: Path | None,
    procedure: str,
) -> Iterator[RunRecord]:
    """Create the run directory and record; write ``results.json`` however the block ends.

    Seeds everything with ``config.seed`` before the block runs. The record's
    status is ``completed`` on success, else ``failed`` with the exception type.
    """
    started_at = utc_now()
    clock = time.perf_counter()
    root = settings.project_root
    run_id = f"{started_at:%Y%m%dT%H%M%SZ}_{config.name}"
    run = RunRecord(
        run_id=run_id,
        run_dir=settings.experiments_dir / "results" / run_id,
        checkpoint_dir=settings.checkpoints_dir / run_id,
        root=root,
        results={},
    )
    git = git_state(root)
    run.run_dir.mkdir(parents=True, exist_ok=False)
    run.results.update(
        {
            "results_schema_version": RESULTS_SCHEMA_VERSION,
            "run_id": run_id,
            "kind": config.kind,
            "procedure": procedure,
            "status": "running",
            "started_at": started_at.isoformat(),
            "seed": config.seed,
            "config_hash": config.config_hash(),
            "config_file": run.rel(config_path.resolve()) if config_path else None,
            "config": config.model_dump(mode="json"),
            "git": git,
            "labeling_note": _LABELING_NOTE,
        }
    )
    with experiment_context(run_id, kind=config.kind, procedure=procedure):
        try:
            seed_everything(config.seed)
            yield run
            run.results["status"] = "completed"
        except BaseException as exc:
            run.results["status"] = "failed"
            run.results["error"] = type(exc).__name__
            raise
        finally:
            run.results["finished_at"] = utc_now().isoformat()
            run.results["duration_seconds"] = time.perf_counter() - clock
            write_json(run.results_path, run.results)
            _log.info(
                "experiment.end",
                status=run.results["status"],
                duration_seconds=round(run.results["duration_seconds"], 2),
                results=run.rel(run.results_path),
            )


@dataclass(frozen=True)
class TrainingData:
    """The dataset and the (possibly subsampled) official-train indices in use."""

    data: MedMNISTData
    train_indices: np.ndarray
    subsample_seed: int | None


def load_training_data(config: ExperimentConfig, settings: CoreSettings) -> TrainingData:
    """Load the configured dataset and select the training indices."""
    data = load_medmnist(
        config.dataset.name, settings.data_dir / "medmnist", image_size=config.dataset.image_size
    )
    seed = derive_seed(config.seed, "subsample")
    indices = select_indices(len(data.train), config.dataset.max_train_samples, seed)
    return TrainingData(data, indices, seed if config.dataset.max_train_samples else None)


def dataset_record(
    prepared: TrainingData, normalization: Normalization, root: Path
) -> dict[str, Any]:
    """Provenance of the data used: source hash, split sizes and normalisation."""
    data = prepared.data
    source = data.source_file
    return {
        "name": data.name,
        "source_file": (
            source.relative_to(root) if source.is_relative_to(root) else source
        ).as_posix(),
        "source_sha256": data.source_sha256,
        "class_names": list(data.class_names),
        "split_sizes": {
            "train_official": len(data.train),
            "train_used": int(prepared.train_indices.size),
            "val": len(data.val),
            "test": len(data.test),
        },
        "train_subsample_seed": prepared.subsample_seed,
        "normalization": {"mean": normalization.mean, "std": normalization.std},
    }


def initial_model(config: ExperimentConfig, data: MedMNISTData, device: torch.device) -> nn.Module:
    """The run's initial model; identical for every kind with the same seed."""
    torch.manual_seed(derive_seed(config.seed, "model_init"))
    return build_model(config.model, data.in_channels, data.num_classes).to(device)


def model_factory(
    config: ExperimentConfig, data: MedMNISTData, device: torch.device
) -> Callable[[], nn.Module]:
    """A zero-argument builder of fresh models with the configured architecture."""

    def build() -> nn.Module:
        return build_model(config.model, data.in_channels, data.num_classes).to(device)

    return build


@dataclass(frozen=True)
class Federation:
    """A FedAvg setup plus what was recorded while building it.

    ``target_data`` is the unlearning target's training split *as trained*
    (canaries included); it is used only by the evaluation harness.
    ``client_val`` is each hospital's local validation set: the official val
    split divided so that each hospital's share mirrors its training class mix.
    """

    setup: FedAvgSetup
    metadata: dict[str, Any]
    target_data: Split | None
    canary: dict[str, Any] | None
    client_val: dict[str, Split]

    def validation_without(self, client_id: str) -> Split:
        """Pooled local validation data of every hospital except ``client_id``."""
        parts = [split for cid, split in self.client_val.items() if cid != client_id]
        return Split(torch.cat([p.images for p in parts]), torch.cat([p.labels for p in parts]))


def build_federation(
    config: ExperimentConfig, prepared: TrainingData, device: torch.device, run_dir: Path
) -> Federation:
    """Partition, plant canaries (if configured), wrap clients, fix normalisation.

    Writes ``partition.json`` (counts, class histograms, index hashes, join rounds
    and canary summary) into ``run_dir``.
    """
    federation = config.federation
    if federation is None:  # unreachable: ExperimentConfig requires it for fedavg
        raise ValueError("fedavg config without a federation section")
    data = prepared.data
    labels = data.train.labels.numpy()
    seed = derive_seed(config.seed, "partition")
    indices = prepared.train_indices
    alpha, preset = federation.dirichlet_alpha, federation.preset
    if federation.partition == "dirichlet" and alpha is not None:
        parts = dirichlet_partition(
            indices,
            labels,
            federation.num_clients,
            num_classes=data.num_classes,
            alpha=alpha,
            seed=seed,
        )
    elif federation.partition == "preset" and preset is not None:
        parts = preset_partition(indices, labels, preset, num_classes=data.num_classes, seed=seed)
    elif federation.partition == "iid":
        parts = iid_partition(indices, federation.num_clients, seed)
    else:  # unreachable: FederationConfig validates the combination
        raise ValueError(f"inconsistent partition settings: {federation.partition}")
    metadata = partition_metadata(
        parts,
        labels,
        data.num_classes,
        seed=seed,
        index_space=f"{data.name}/train (official split indices)",
        strategy=federation.partition,
    )
    join_rounds = {cid: federation.join_round(cid) for cid in parts}
    metadata.update(
        dirichlet_alpha=federation.dirichlet_alpha,
        preset=federation.preset,
        join_rounds=join_rounds,
    )
    # Local validation sets: split the official val split with each hospital's
    # empirical training class shares, so it mirrors that hospital's class mix.
    counts = np.stack(
        [np.bincount(labels[idx], minlength=data.num_classes) for idx in parts.values()], axis=1
    ).astype(np.float64)
    totals = counts.sum(axis=1, keepdims=True)
    shares = np.where(totals > 0, counts / np.maximum(totals, 1), 1 / len(parts))
    val_parts = class_share_partition(
        np.arange(len(data.val)),
        data.val.labels.numpy(),
        shares,
        derive_seed(config.seed, "partition", "validation"),
    )
    client_val = {cid: data.val.subset(idx) for cid, idx in val_parts.items()}
    val_labels = data.val.labels.numpy()
    metadata["validation"] = {
        "rule": "official val split divided per class by each hospital's training class share",
        "clients": {
            cid: {
                "num_samples": int(idx.size),
                "class_histogram": np.bincount(
                    val_labels[idx], minlength=data.num_classes
                ).tolist(),
                "indices_sha256": indices_sha256(idx),
            }
            for cid, idx in val_parts.items()
        },
    }
    splits = {cid: data.train.subset(idx) for cid, idx in parts.items()}
    canary = None
    target_data = None
    if config.unlearning is not None:
        target = config.unlearning.target_client
        fraction = config.unlearning.canary_fraction
        if fraction is not None:
            label = config.unlearning.canary_label
            if label >= data.num_classes:
                raise ValueError(f"canary_label {label} >= number of classes {data.num_classes}")
            canary_seed = derive_seed(config.seed, "canary")
            splits[target], positions = plant_canaries(
                splits[target], fraction=fraction, label=label, seed=canary_seed
            )
            canary = {
                "enabled": True,
                "evaluation_technique": True,
                "note": _CANARY_NOTE,
                "rule": CANARY_RULE,
                "target_client": target,
                "fraction": fraction,
                "label": label,
                "label_name": data.class_names[label],
                "count": int(positions.size),
                "seed": canary_seed,
                "train_indices_sha256": indices_sha256(parts[target][positions]),
            }
            metadata["canary"] = {k: canary[k] for k in ("count", "label", "train_indices_sha256")}
        target_data = splits[target]
    save_partition_metadata(metadata, run_dir / "partition.json")
    clients = tuple(SimulatedClient(cid, split) for cid, split in splits.items())
    setup = FedAvgSetup(
        clients=clients,
        rounds=federation.rounds,
        training=config.training,
        normalization=founding_normalization(clients, join_rounds),
        device=device,
        augment=config.dataset.augment,
        seed=config.seed,
        val=data.val,
        num_classes=data.num_classes,
        eval_batch_size=config.runtime.eval_batch_size,
        join_rounds=join_rounds,
    )
    return Federation(setup, metadata, target_data, canary, client_val)


def partition_record(federation: Federation, run: RunRecord) -> dict[str, Any]:
    """Compact partition summary for results.json (details in partition.json)."""
    meta = federation.metadata
    return {
        "path": run.rel(run.run_dir / "partition.json"),
        "strategy": meta["strategy"],
        "dirichlet_alpha": meta["dirichlet_alpha"],
        "preset": meta["preset"],
        "partition_sha256": meta["partition_sha256"],
        "join_rounds": meta["join_rounds"],
        "clients": {
            cid: {"num_samples": m["num_samples"], "class_histogram": m["class_histogram"]}
            for cid, m in meta["clients"].items()
        },
    }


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


def run_experiment(
    config: ExperimentConfig, settings: CoreSettings, *, config_path: Path | None = None
) -> RunOutcome:
    """Run ``config`` end to end (``kind`` selects the procedure) and write ``results.json``."""
    with recorded_run(config, settings, config_path=config_path, procedure=config.kind) as run:
        device = resolve_device(config.runtime.device)
        run.results["environment"] = runtime_environment(device)
        _log.info("experiment.start", device=str(device), config_hash=run.results["config_hash"])
        prepared = load_training_data(config, settings)
        data = prepared.data
        model = initial_model(config, data, device)
        if config.kind == "centralized":
            section, normalization = _run_centralized(
                model, data, prepared.train_indices, config, device
            )
        else:
            federation = build_federation(config, prepared, device, run.run_dir)
            normalization = federation.setup.normalization
            rounds = run_fedavg(
                model,
                federation.setup,
                checkpoint_dir=run.checkpoint_dir,
                checkpoint_metadata={"run_id": run.run_id, "config_hash": config.config_hash()},
            )
            section = {
                "partition": partition_record(federation, run),
                "rounds": [result.to_dict(relative_to=run.root) for result in rounds],
                "loop_seconds": sum(result.seconds for result in rounds),
            }
            if federation.canary is not None:
                run.results["canary"] = federation.canary
        test = evaluate(
            model,
            data.test,
            num_classes=data.num_classes,
            normalization=normalization,
            device=device,
            batch_size=config.runtime.eval_batch_size,
        )
        final = save_checkpoint(
            run.checkpoint_dir,
            "final",
            model.state_dict(),
            {"run_id": run.run_id, "config_hash": config.config_hash(), "test": test.to_dict()},
        )
        run.results["dataset"] = dataset_record(prepared, normalization, run.root)
        run.results["model"] = {"name": config.model.name, "parameters": count_parameters(model)}
        run.results["metrics"] = {config.kind: section, "test": test.to_dict()}
        run.results["checkpoints"] = {
            "final": {"path": run.rel(final.metadata_path), "weights_sha256": final.weights_sha256}
        }
    return RunOutcome(run.run_id, run.results_path, run.results)
