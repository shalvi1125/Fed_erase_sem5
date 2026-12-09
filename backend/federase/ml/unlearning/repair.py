"""Repair: a few FedAvg rounds with the remaining hospitals after an approximate removal.

Rounds start from the given model with fresh, attempt-specific client seeds; the
target is not part of the federation. With a ``recovery_target``, repair stops
as soon as accuracy on the remaining hospitals' validation data reaches it
(checked before the first round too, so an already-recovered model costs no
rounds); without one it runs all ``max_rounds``.
"""

import time
from dataclasses import asdict, dataclass, replace
from typing import Any

from pydantic import Field
from torch import nn

from federase.core.config import StrictModel
from federase.ml.datasets.medmnist_loader import Split
from federase.ml.events import EventEmitter
from federase.ml.federated.fedavg import FedAvgSetup, run_fedavg
from federase.ml.training.evaluator import evaluate
from federase.ml.unlearning.probe import DistanceProbe

__all__ = ["RepairResult", "RepairSettings", "repair", "validation_accuracy"]


class RepairSettings(StrictModel):
    """Early stopping: stop once validation accuracy >= ``recovery_fraction`` x original."""

    recovery_fraction: float = Field(gt=0, le=1)


@dataclass(frozen=True)
class RepairResult:
    """What repair did: rounds run, validation accuracy before/after each round, bytes."""

    max_rounds: int
    rounds_run: int
    compressed: bool
    recovery_target: float | None
    recovered: bool | None
    val_accuracies: tuple[float, ...]  # index 0 = before the first repair round
    bytes_communicated: int
    seconds: float

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {**asdict(self), "val_accuracies": list(self.val_accuracies)}


def validation_accuracy(model: nn.Module, validation: Split, setup: FedAvgSetup) -> float:
    """Accuracy of ``model`` on ``validation`` with the setup's normalisation."""
    return evaluate(
        model,
        validation,
        num_classes=setup.num_classes,
        normalization=setup.normalization,
        device=setup.device,
        batch_size=setup.eval_batch_size,
    ).accuracy


def repair(
    model: nn.Module,
    remaining: FedAvgSetup,
    *,
    max_rounds: int,
    compress: bool,
    validation: Split,
    seed: int,
    recovery_target: float | None,
    emitter: EventEmitter,
    label: str,
    per_model_bytes: int,
    probe: DistanceProbe | None = None,
) -> RepairResult:
    """Run up to ``max_rounds`` FedAvg rounds in place on ``model``.

    Args:
        model: Model to repair (modified in place).
        remaining: Federation of the remaining hospitals only (target removed).
        max_rounds: Upper bound on rounds.
        compress: Upload float16 updates.
        validation: Pooled validation data of the remaining hospitals.
        seed: Seed for this repair's client randomness.
        recovery_target: Accuracy at which to stop early; None = run every round.
        emitter: Receives one ``repair.round`` event per round.
        label: Which ladder rung is repairing (for events).
        per_model_bytes: Size of the model, for the communication count.
        probe: Optional live distance to the retrained reference, added to each event.
    """
    started = time.perf_counter()
    setup = replace(
        remaining,
        rounds=max(max_rounds, 1),
        seed=seed,
        join_rounds={},  # every remaining hospital takes part from the first repair round
        compress_updates=compress,
    )
    accuracies = [validation_accuracy(model, validation, setup)]
    rounds_run = 0

    def recovered() -> bool:
        return recovery_target is not None and accuracies[-1] >= recovery_target

    while rounds_run < max_rounds and not recovered():
        rounds_run += 1
        run_fedavg(model, replace(setup, rounds=rounds_run), start_round=rounds_run, validate=False)
        accuracies.append(validation_accuracy(model, validation, setup))
        emitter.emit(
            "repair.round",
            {
                "strategy": label,
                "round": rounds_run,
                "max_rounds": max_rounds,
                "val_accuracy": accuracies[-1],
                "recovery_target": recovery_target,
                "compressed": compress,
                **({} if probe is None else probe.measure(model.state_dict())),
            },
        )
    upload = per_model_bytes // 2 if compress else per_model_bytes
    return RepairResult(
        max_rounds=max_rounds,
        rounds_run=rounds_run,
        compressed=compress,
        recovery_target=recovery_target,
        recovered=None if recovery_target is None else recovered(),
        val_accuracies=tuple(accuracies),
        bytes_communicated=rounds_run * len(setup.clients) * (per_model_bytes + upload),
        seconds=time.perf_counter() - started,
    )
