"""Simulated federated averaging (FedAvg, McMahan et al. 2017) in plain PyTorch.

Each :class:`SimulatedClient` holds only its own partition and never sees
another client's samples; the server sees only model weights, sample counts and
per-channel pixel moments (for normalisation). Clients are stateless between
rounds: every round starts from the global weights with a fresh optimizer, and
each client's randomness (shuffling, augmentation, dropout) comes from a seed
derived from ``(seed, client_id, round)``. A client's update is therefore a
deterministic function of the global weights, its own data and that seed, which
is what lets later phases replay or drop a single client's contribution.

Contribution tracking hook: pass ``tracker`` to :func:`run_fedavg`. It is called
once per client per round with the full :class:`ClientUpdate` (weights, delta to
the round's global model, sample count, metrics) *before* aggregation.
"""

import copy
import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import torch
from torch import Tensor, nn

from federase.core.config import TrainingConfig
from federase.core.logging import get_logger
from federase.core.seeding import derive_seed
from federase.ml.datasets.medmnist_loader import ChannelMoments, Normalization, Split
from federase.ml.training.checkpoint import CheckpointInfo, save_checkpoint
from federase.ml.training.evaluator import EvalResult, evaluate
from federase.ml.training.trainer import train_epochs

__all__ = [
    "ClientUpdate",
    "RoundResult",
    "SimulatedClient",
    "StateDict",
    "UpdateTracker",
    "fedavg_aggregate",
    "run_fedavg",
    "update_l2_norm",
]

StateDict = dict[str, Tensor]

_log = get_logger("federase.ml.fedavg")


@dataclass(frozen=True)
class ClientUpdate:
    """One client's result for one round, as handed to the tracker.

    ``weights`` is the client's model after local training and ``delta`` is
    ``weights - global_weights`` for the global model it received (floating
    point entries only). Both are detached CPU tensors.
    """

    round_index: int
    client_id: str
    num_samples: int
    weights: StateDict
    delta: StateDict
    train_loss: float
    train_accuracy: float
    update_l2_norm: float
    train_seconds: float

    def metrics(self) -> dict[str, Any]:
        """JSON-ready metrics without tensors."""
        return {
            "client_id": self.client_id,
            "num_samples": self.num_samples,
            "train_loss": self.train_loss,
            "train_accuracy": self.train_accuracy,
            "update_l2_norm": self.update_l2_norm,
            "train_seconds": self.train_seconds,
        }


UpdateTracker = Callable[[ClientUpdate], None]
"""Receives every client update before aggregation (contribution tracking, Phase 2)."""


@dataclass(frozen=True)
class RoundResult:
    """Global model metrics after one round, plus each client's metrics."""

    round_index: int
    val: EvalResult
    clients: tuple[dict[str, Any], ...]
    seconds: float
    checkpoint: CheckpointInfo | None

    def to_dict(self, relative_to: Path | None = None) -> dict[str, Any]:
        """JSON-ready representation; checkpoint paths relative to ``relative_to``."""
        checkpoint = None
        if self.checkpoint is not None:
            path = self.checkpoint.metadata_path
            if relative_to is not None and path.is_relative_to(relative_to):
                path = path.relative_to(relative_to)
            checkpoint = {"path": path.as_posix(), "weights_sha256": self.checkpoint.weights_sha256}
        return {
            "round": self.round_index,
            "val": self.val.to_dict(),
            "seconds": self.seconds,
            "clients": list(self.clients),
            "checkpoint": checkpoint,
        }


def _cpu_state(model: nn.Module) -> StateDict:
    return {key: value.detach().cpu().clone() for key, value in model.state_dict().items()}


def update_l2_norm(delta: Mapping[str, Tensor]) -> float:
    """L2 norm of an update over all its entries, accumulated in float64."""
    return math.sqrt(sum(float(value.double().square().sum()) for value in delta.values()))


def fedavg_aggregate(
    states: Sequence[Mapping[str, Tensor]], num_samples: Sequence[int]
) -> StateDict:
    """Sample-weighted average: ``sum_k (n_k / sum_j n_j) * w_k`` for every entry.

    Floating-point entries are averaged in float64 and cast back to their dtype.
    Non-floating entries (e.g. integer counters) must be identical across clients.

    Raises:
        ValueError: On empty input, mismatched keys or shapes, or non-positive counts.
    """
    if not states or len(states) != len(num_samples):
        raise ValueError("need one sample count per state, and at least one state")
    if any(count <= 0 for count in num_samples):
        raise ValueError("sample counts must be positive")
    keys = list(states[0])
    if any(list(state) != keys for state in states[1:]):
        raise ValueError("all states must have the same keys in the same order")
    total = float(sum(num_samples))
    result: StateDict = {}
    for key in keys:
        reference = states[0][key]
        if any(state[key].shape != reference.shape for state in states[1:]):
            raise ValueError(f"shape mismatch for {key!r}")
        if reference.is_floating_point():
            averaged = sum(
                (
                    state[key].double() * (count / total)
                    for state, count in zip(states, num_samples, strict=True)
                ),
                start=torch.zeros_like(reference, dtype=torch.float64),
            )
            result[key] = averaged.to(reference.dtype)
        else:
            if any(not torch.equal(state[key], reference) for state in states[1:]):
                raise ValueError(f"non-floating entry {key!r} differs between clients")
            result[key] = reference.clone()
    return result


class SimulatedClient:
    """A simulated hospital. It holds only its own partition of the training data."""

    def __init__(self, client_id: str, data: Split) -> None:
        """Wrap this client's private data."""
        if len(data) == 0:
            raise ValueError(f"{client_id} has no samples")
        self.client_id = client_id
        self._data = data

    @property
    def num_samples(self) -> int:
        """Number of local training samples (shared with the server for weighting)."""
        return len(self._data)

    def channel_moments(self) -> ChannelMoments:
        """Per-channel pixel moments of the local data (aggregate statistics only)."""
        return ChannelMoments.from_images(self._data.images)

    def fit(
        self,
        global_model: nn.Module,
        *,
        round_index: int,
        training: TrainingConfig,
        normalization: Normalization,
        device: torch.device,
        augment: bool,
        seed: int,
    ) -> ClientUpdate:
        """Train a copy of the global model on local data for ``training.epochs`` epochs."""
        client_seed = derive_seed(seed, "fedavg", self.client_id, round_index)
        global_state = _cpu_state(global_model)
        model = copy.deepcopy(global_model)
        started = time.perf_counter()
        with torch.random.fork_rng(devices=[device] if device.type == "cuda" else []):
            torch.manual_seed(client_seed)
            epochs = train_epochs(
                model,
                self._data,
                training,
                normalization=normalization,
                device=device,
                generator=torch.Generator().manual_seed(client_seed),
                augment=augment,
            )
        seconds = time.perf_counter() - started
        weights = _cpu_state(model)
        delta = {
            key: weights[key] - global_state[key]
            for key in weights
            if weights[key].is_floating_point()
        }
        return ClientUpdate(
            round_index=round_index,
            client_id=self.client_id,
            num_samples=self.num_samples,
            weights=weights,
            delta=delta,
            train_loss=epochs[-1].loss,
            train_accuracy=epochs[-1].accuracy,
            update_l2_norm=update_l2_norm(delta),
            train_seconds=seconds,
        )


def run_fedavg(
    model: nn.Module,
    clients: Sequence[SimulatedClient],
    *,
    rounds: int,
    training: TrainingConfig,
    normalization: Normalization,
    device: torch.device,
    augment: bool,
    seed: int,
    val: Split,
    num_classes: int,
    eval_batch_size: int = 1024,
    checkpoint_dir: Path | None = None,
    checkpoint_metadata: Mapping[str, Any] | None = None,
    tracker: UpdateTracker | None = None,
) -> list[RoundResult]:
    """Run ``rounds`` of FedAvg in place on ``model`` (the global model).

    Each round: every client trains from the current global weights; each update
    goes to ``tracker`` (if given); the server averages the client weights by
    sample count; the new global model is evaluated on ``val`` and, if
    ``checkpoint_dir`` is set, checkpointed as ``round_NNN``.
    """
    ids = [client.client_id for client in clients]
    if len(set(ids)) != len(ids):
        raise ValueError("client ids must be unique")
    model.to(device)
    results: list[RoundResult] = []
    for round_index in range(1, rounds + 1):
        started = time.perf_counter()
        updates: list[ClientUpdate] = []
        for client in clients:
            update = client.fit(
                model,
                round_index=round_index,
                training=training,
                normalization=normalization,
                device=device,
                augment=augment,
                seed=seed,
            )
            if tracker is not None:
                tracker(update)  # <- contribution-tracking hook (Phase 2)
            updates.append(update)
        model.load_state_dict(
            fedavg_aggregate([u.weights for u in updates], [u.num_samples for u in updates])
        )
        val_result = evaluate(
            model,
            val,
            num_classes=num_classes,
            normalization=normalization,
            device=device,
            batch_size=eval_batch_size,
        )
        checkpoint = None
        if checkpoint_dir is not None:
            checkpoint = save_checkpoint(
                checkpoint_dir,
                f"round_{round_index:03d}",
                model.state_dict(),
                {
                    **(checkpoint_metadata or {}),
                    "round": round_index,
                    "clients": ids,
                    "val_accuracy": val_result.accuracy,
                },
            )
        result = RoundResult(
            round_index=round_index,
            val=val_result,
            clients=tuple(update.metrics() for update in updates),
            seconds=time.perf_counter() - started,
            checkpoint=checkpoint,
        )
        results.append(result)
        _log.info(
            "fedavg.round",
            round=round_index,
            rounds=rounds,
            val_accuracy=round(val_result.accuracy, 4),
            val_loss=round(val_result.loss, 4),
            seconds=round(result.seconds, 2),
            update_l2_norms={u.client_id: round(u.update_l2_norm, 4) for u in updates},
        )
    return results
