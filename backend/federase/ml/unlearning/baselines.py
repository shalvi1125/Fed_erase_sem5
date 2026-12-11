"""Unlearning baselines. Each returns a NEW model and its measured cost.

The original model and its stored artefacts are only read (from verified
checkpoints), never modified. Costs:

* ``wall_seconds`` - measured wall time of the method.
* ``rounds`` - FedAvg rounds run.
* ``bytes_communicated`` - each participant downloads the global model and
  uploads its update every round: ``sum_t |P_t| * 2 * model_bytes`` (the
  upload is halved when updates are compressed to float16).
* ``storage_bytes`` - size of the stored artefacts (checkpoints, deltas) the
  method had to read, i.e. what must be retained to make it possible.

See docs/influence.md for what each method can and cannot remove.
"""

import time
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any

from torch import Tensor, nn

from federase.ml.contribution.tracker import ContributionRepository
from federase.ml.datasets.medmnist_loader import Normalization
from federase.ml.federated.fedavg import FedAvgSetup, run_fedavg
from federase.ml.training.checkpoint import load_checkpoint, state_dict_sha256

__all__ = [
    "ModelFactory",
    "UnlearnedModel",
    "UnlearningCost",
    "checkpoint_bytes",
    "communication_bytes",
    "model_bytes",
    "retrain_without",
    "rollback_and_continue",
    "subtract_contributions",
]

ModelFactory = Callable[[], nn.Module]
"""Builds a fresh model of the original architecture on the target device."""


@dataclass(frozen=True)
class UnlearningCost:
    """Measured cost of one method."""

    wall_seconds: float
    rounds: int
    bytes_communicated: int
    storage_bytes: int

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return asdict(self)


@dataclass(frozen=True)
class UnlearnedModel:
    """A model produced by an unlearning method, with the normalisation it expects."""

    method: str
    model: nn.Module
    normalization: Normalization
    cost: UnlearningCost
    details: dict[str, Any]


def model_bytes(state: Mapping[str, Tensor]) -> int:
    """Bytes needed to transmit the state once."""
    return sum(value.numel() * value.element_size() for value in state.values())


def communication_bytes(setup: FedAvgSetup, start_round: int, per_model: int) -> int:
    """``sum_{t=start..R} |P_t| * (download + upload)`` bytes.

    Download is the full model; upload is the full model, or half of it when
    ``setup.compress_updates`` (float16 updates of a float32 model).
    """
    upload = per_model // 2 if setup.compress_updates else per_model
    return sum(
        len(setup.participants(t)) * (per_model + upload)
        for t in range(start_round, setup.rounds + 1)
    )


def checkpoint_bytes(metadata_path: Path) -> int:
    """Size on disk of a checkpoint: its metadata JSON plus its weights file."""
    return metadata_path.stat().st_size + metadata_path.with_suffix(".pt").stat().st_size


def _fresh(model_factory: ModelFactory, state: Mapping[str, Tensor]) -> nn.Module:
    model = model_factory()
    model.load_state_dict(dict(state))
    return model


RoundStart = Callable[[int, tuple[str, ...]], None]


def retrain_without(
    target: str,
    setup: FedAvgSetup,
    *,
    initial_checkpoint: Path,
    model_factory: ModelFactory,
    on_round_start: RoundStart | None = None,
) -> UnlearnedModel:
    """(a) Full retrain: FedAvg from the same ``w_0``, seeds and partitions, minus ``target``.

    The target client object is removed from the setup before training starts,
    so its data is never accessed. Normalisation is recomputed from the
    remaining founding clients (unchanged when the target joined late). If the
    target was the only founder, the earliest remaining joiners found the
    retrain and the rounds before they join are idle, as they would have been.
    ``on_round_start(round, participants)`` reports progress (it changes nothing).
    """
    started = time.perf_counter()
    initial = load_checkpoint(initial_checkpoint)
    remaining = setup.without(target, renormalize=True)
    model = _fresh(model_factory, initial.state_dict)
    run_fedavg(model, remaining, validate=False, on_round_start=on_round_start)
    per_model = model_bytes(initial.state_dict)
    return UnlearnedModel(
        method="retrain",
        model=model,
        normalization=remaining.normalization,
        cost=UnlearningCost(
            wall_seconds=time.perf_counter() - started,
            rounds=remaining.active_rounds(),
            bytes_communicated=communication_bytes(remaining, 1, per_model),
            storage_bytes=checkpoint_bytes(initial_checkpoint),
        ),
        details={
            "initial_state_sha256": initial.state_sha256,
            "clients": [c.client_id for c in remaining.clients],
            "normalization_changed": remaining.normalization != setup.normalization,
        },
    )


def subtract_contributions(
    target: str,
    *,
    final_checkpoint: Path,
    repository: ContributionRepository,
    model_factory: ModelFactory,
    normalization: Normalization,
) -> UnlearnedModel:
    """(b) Naive subtraction: ``w_T - sum_t delta_{target,t}`` from the stored deltas."""
    started = time.perf_counter()
    final = load_checkpoint(final_checkpoint)
    records = repository.records(client_id=target)
    if not records:
        raise ValueError(f"no stored contributions for {target}")
    state = {key: value.double() for key, value in final.state_dict.items()}
    for record in records:
        for key, value in repository.load_delta(record).items():
            state[key] -= value.double()
    model = _fresh(
        model_factory, {key: state[key].to(final.state_dict[key].dtype) for key in state}
    )
    delta_bytes = sum(r.delta.size_bytes for r in records if r.delta is not None)
    return UnlearnedModel(
        method="subtraction",
        model=model,
        normalization=normalization,
        cost=UnlearningCost(
            wall_seconds=time.perf_counter() - started,
            rounds=0,
            bytes_communicated=0,
            storage_bytes=checkpoint_bytes(final_checkpoint) + delta_bytes,
        ),
        details={"subtracted_rounds": [r.round_index for r in records]},
    )


def rollback_and_continue(
    target: str,
    setup: FedAvgSetup,
    *,
    checkpoint_dir: Path,
    model_factory: ModelFactory,
    on_round_start: RoundStart | None = None,
) -> UnlearnedModel:
    """(c) Roll back to before ``target`` joined, then continue FedAvg without it.

    The restored weights are verified (file and content SHA-256) and their
    content hash is reported, so the exact rollback point is auditable.
    Normalisation is kept: the checkpoint was trained with it.
    ``on_round_start(round, participants)`` reports progress (it changes nothing).
    """
    started = time.perf_counter()
    rollback_round = setup.join_round(target) - 1
    checkpoint = checkpoint_dir / f"round_{rollback_round:03d}.json"
    loaded = load_checkpoint(checkpoint)
    model = _fresh(model_factory, loaded.state_dict)
    restored_sha256 = state_dict_sha256(model.state_dict())
    remaining = setup.without(target, renormalize=False)
    run_fedavg(
        model,
        remaining,
        start_round=rollback_round + 1,
        validate=False,
        on_round_start=on_round_start,
    )
    return UnlearnedModel(
        method="rollback",
        model=model,
        normalization=remaining.normalization,
        cost=UnlearningCost(
            wall_seconds=time.perf_counter() - started,
            rounds=remaining.rounds - rollback_round,
            bytes_communicated=communication_bytes(
                remaining, rollback_round + 1, model_bytes(loaded.state_dict)
            ),
            storage_bytes=checkpoint_bytes(checkpoint),
        ),
        details={
            "rollback_round": rollback_round,
            "checkpoint_state_sha256": loaded.state_sha256,
            "restored_state_sha256": restored_sha256,
            "normalization_includes_target": setup.join_round(target) == 1,
        },
    )
