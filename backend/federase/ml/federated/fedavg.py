"""Simulated federated averaging (FedAvg, McMahan et al. 2017) in plain PyTorch.

Each :class:`SimulatedClient` holds only its own partition and never sees
another client's samples; the server sees only model weights, sample counts and
per-channel pixel moments (for normalisation). Clients are stateless between
rounds: every round starts from the global weights with a fresh optimizer, and
each client's randomness (shuffling, augmentation, dropout) comes from a seed
derived from ``(seed, client_id, round)``. A client's update is therefore a
deterministic function of the global weights, its own data and that seed, which
is what lets the unlearning baselines replay or drop a single client.

With ``FedAvgSetup.compress_updates`` each client uploads its update
``w_client - w_global`` as float16 (half the upload bytes); the server
aggregates the decompressed weights. Unlearning repair rounds use this when
the policy flags low bandwidth.

Clients may join late (``FedAvgSetup.join_rounds``). Normalisation constants are
fixed when the federation starts, from the *founding* clients (join round 1), so
a late joiner never influences preprocessing. A federation that lost every
round-1 client (a retrain without its only founder) starts when its first
remaining client joins: those clients found it, and the rounds before are idle
(nobody trains and the global model is unchanged), exactly as the federation
would have run without the removed clients.

Contribution tracking hook: pass ``tracker`` (an :class:`UpdateTracker`) to
:func:`run_fedavg`. ``on_client_update`` receives every :class:`ClientUpdate`
before aggregation; ``on_round_end`` then receives a :class:`RoundSummary` with
the aggregation weights, the global weights before and after, and the
checkpoints, which only exist once the round has been aggregated. An optional
``on_round_start`` callback receives each round's index and participant ids
before any client trains (progress reporting).
"""

import copy
import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any, Protocol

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
    "FedAvgSetup",
    "RoundResult",
    "RoundSummary",
    "SimulatedClient",
    "StateDict",
    "UpdateTracker",
    "compress_update",
    "fedavg_aggregate",
    "founding_normalization",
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


@dataclass(frozen=True)
class RoundSummary:
    """What the server knows once round ``round_index`` is aggregated.

    ``weights[c] = n_c / sum(n)`` over this round's participants, exactly as used
    by :func:`fedavg_aggregate`; ``global_before``/``global_after`` are the global
    weights the clients received and the aggregate (detached CPU tensors).
    """

    round_index: int
    weights: dict[str, float]
    global_before: StateDict
    global_after: StateDict
    checkpoint_before: CheckpointInfo | None
    checkpoint_after: CheckpointInfo | None
    val_accuracy: float | None = None


class UpdateTracker(Protocol):
    """Contribution-tracking hook (implemented by ``federase.ml.contribution.tracker``)."""

    def on_client_update(self, update: ClientUpdate) -> None:
        """Receive one client's update, before aggregation."""

    def on_round_end(self, summary: RoundSummary) -> None:
        """Receive the aggregation result of the round whose updates were just reported."""


@dataclass(frozen=True)
class RoundResult:
    """Global model metrics after one round, plus each participant's metrics."""

    round_index: int
    val: EvalResult | None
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
            "val": None if self.val is None else self.val.to_dict(),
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

    @property
    def data(self) -> Split:
        """The local split. Only the evaluation harness may read it, never a method."""
        return self._data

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


def compress_update(update: ClientUpdate, global_state: Mapping[str, Tensor]) -> ClientUpdate:
    """The update as the server receives it when uploads are float16: ``w + fp16(delta)``."""
    delta = {key: value.half().to(value.dtype) for key, value in update.delta.items()}
    weights = {
        key: global_state[key] + delta[key] if key in delta else value
        for key, value in update.weights.items()
    }
    return replace(update, weights=weights, delta=delta, update_l2_norm=update_l2_norm(delta))


def founding_normalization(
    clients: Sequence[SimulatedClient], join_rounds: Mapping[str, int]
) -> Normalization:
    """Normalisation from the summed moments of the founding clients.

    The founders are the clients that join first: round 1 in every configured
    federation. Once every round-1 client has been removed, the earliest remaining
    joiners found the federation instead.
    """
    if not clients:
        raise ValueError("no client to compute normalisation from")
    first = min(join_rounds.get(c.client_id, 1) for c in clients)
    founders = [c for c in clients if join_rounds.get(c.client_id, 1) == first]
    return ChannelMoments.combine(c.channel_moments() for c in founders).normalization()


@dataclass(frozen=True)
class FedAvgSetup:
    """Everything that defines a FedAvg run apart from the starting weights."""

    clients: tuple[SimulatedClient, ...]
    rounds: int
    training: TrainingConfig
    normalization: Normalization
    device: torch.device
    augment: bool
    seed: int
    val: Split
    num_classes: int
    eval_batch_size: int = 1024
    join_rounds: Mapping[str, int] = field(default_factory=dict)
    compress_updates: bool = False

    def __post_init__(self) -> None:
        """Check client ids and join rounds."""
        ids = [client.client_id for client in self.clients]
        if not ids or len(set(ids)) != len(ids):
            raise ValueError("need at least one client, with unique ids")
        if set(self.join_rounds) - set(ids):
            raise ValueError("join_rounds names a client that is not in the federation")

    def join_round(self, client_id: str) -> int:
        """First round ``client_id`` trains in (default 1)."""
        return self.join_rounds.get(client_id, 1)

    def participants(self, round_index: int) -> tuple[SimulatedClient, ...]:
        """Clients that train in ``round_index``, in setup order."""
        return tuple(c for c in self.clients if self.join_round(c.client_id) <= round_index)

    def active_rounds(self, start_round: int = 1) -> int:
        """Rounds from ``start_round`` on in which at least one client trains."""
        return sum(1 for t in range(start_round, self.rounds + 1) if self.participants(t))

    def without(self, client_id: str, *, renormalize: bool) -> "FedAvgSetup":
        """The same federation minus ``client_id`` (whose data is then never accessed).

        Args:
            client_id: Client to drop.
            renormalize: Recompute normalisation from the remaining founding clients
                (a true from-scratch retrain); otherwise keep the current constants.
        """
        remaining = tuple(c for c in self.clients if c.client_id != client_id)
        if len(remaining) == len(self.clients):
            raise ValueError(f"{client_id} is not in the federation")
        join_rounds = {k: v for k, v in self.join_rounds.items() if k != client_id}
        normalization = (
            founding_normalization(remaining, join_rounds) if renormalize else self.normalization
        )
        return replace(
            self, clients=remaining, join_rounds=join_rounds, normalization=normalization
        )


def run_fedavg(
    model: nn.Module,
    setup: FedAvgSetup,
    *,
    start_round: int = 1,
    validate: bool = True,
    checkpoint_dir: Path | None = None,
    checkpoint_metadata: Mapping[str, Any] | None = None,
    tracker: UpdateTracker | None = None,
    on_round_start: Callable[[int, tuple[str, ...]], None] | None = None,
) -> list[RoundResult]:
    """Run FedAvg rounds ``start_round..setup.rounds`` in place on ``model`` (the global model).

    Each round: every participating client trains from the current global
    weights; each update goes to ``tracker.on_client_update``; the server
    averages the client weights by sample count; the new global model is
    (optionally) validated and checkpointed as ``round_NNN``; then
    ``tracker.on_round_end`` receives the round summary. With ``checkpoint_dir``,
    the starting weights are also saved, as ``round_{start_round - 1}``.

    A round before any client has joined (possible only once every founding
    client was removed) is idle: nothing trains, the global model is unchanged,
    the tracker and ``on_round_start`` are not called, and its checkpoint (if any)
    repeats the previous weights so round numbering stays aligned.
    """
    if not 1 <= start_round <= setup.rounds:
        raise ValueError(f"start_round must be in [1, {setup.rounds}]")
    model.to(setup.device)
    meta = dict(checkpoint_metadata or {})
    previous: CheckpointInfo | None = None
    if checkpoint_dir is not None:
        previous = save_checkpoint(
            checkpoint_dir,
            f"round_{start_round - 1:03d}",
            model.state_dict(),
            {**meta, "round": start_round - 1, "clients": []},
        )
    results: list[RoundResult] = []
    for round_index in range(start_round, setup.rounds + 1):
        started = time.perf_counter()
        participants = setup.participants(round_index)
        if participants and on_round_start is not None:
            on_round_start(round_index, tuple(c.client_id for c in participants))
        global_before = _cpu_state(model)
        updates: list[ClientUpdate] = []
        for client in participants:
            update = client.fit(
                model,
                round_index=round_index,
                training=setup.training,
                normalization=setup.normalization,
                device=setup.device,
                augment=setup.augment,
                seed=setup.seed,
            )
            if setup.compress_updates:
                update = compress_update(update, global_before)
            if tracker is not None:
                tracker.on_client_update(update)  # <- contribution-tracking hook
            updates.append(update)
        counts = [u.num_samples for u in updates]
        if updates:  # an idle round leaves the global model as it was
            model.load_state_dict(fedavg_aggregate([u.weights for u in updates], counts))
        val_result = (
            evaluate(
                model,
                setup.val,
                num_classes=setup.num_classes,
                normalization=setup.normalization,
                device=setup.device,
                batch_size=setup.eval_batch_size,
            )
            if validate
            else None
        )
        ids = [u.client_id for u in updates]
        checkpoint = None
        if checkpoint_dir is not None:
            checkpoint = save_checkpoint(
                checkpoint_dir,
                f"round_{round_index:03d}",
                model.state_dict(),
                {
                    **meta,
                    "round": round_index,
                    "clients": ids,
                    "val_accuracy": None if val_result is None else val_result.accuracy,
                },
            )
        if tracker is not None and updates:
            total = float(sum(counts))
            tracker.on_round_end(
                RoundSummary(
                    round_index=round_index,
                    weights={u.client_id: u.num_samples / total for u in updates},
                    global_before=global_before,
                    global_after=_cpu_state(model),
                    checkpoint_before=previous,
                    checkpoint_after=checkpoint,
                    val_accuracy=None if val_result is None else val_result.accuracy,
                )
            )
        previous = checkpoint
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
            rounds=setup.rounds,
            clients=ids,
            val_accuracy=None if val_result is None else round(val_result.accuracy, 4),
            seconds=round(result.seconds, 2),
            update_l2_norms={u.client_id: round(u.update_l2_norm, 4) for u in updates},
        )
    return results
