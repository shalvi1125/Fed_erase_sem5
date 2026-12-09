"""FedErase: calibrated subtraction of a hospital's stored influence, then repair.

1. Load the target's stored weighted deltas and accumulate them per parameter:
   ``D = sum_t delta_{target,t}`` (docs/influence.md).
2. Calibrate a scale ``s_l`` in ``[0, 1]`` per layer (module) by line search on
   the REMAINING hospitals' validation data only: layers are visited from the
   output towards the input, and each gets the largest grid value whose model
   ``w_T - sum_l s_l D_l`` keeps validation accuracy within
   ``max_val_accuracy_drop`` of the original's. ``s = 1`` everywhere is naive
   subtraction; ``s = 0`` keeps the layer as it is. ``0`` must be in the grid,
   so a feasible choice always exists.
3. Repair with a few FedAvg rounds of the remaining hospitals (repair.py).

The target's data (train or validation) is never read. See
docs/fed_erase_method.md for why this is an approximation.
"""

import math
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Annotated, Any

from pydantic import BeforeValidator, Field, field_validator
from torch import Tensor

from federase.core.config import StrictModel
from federase.core.seeding import derive_seed
from federase.ml.contribution.tracker import ContributionRecord, ContributionRepository
from federase.ml.datasets.medmnist_loader import Split
from federase.ml.events import EventEmitter
from federase.ml.federated.fedavg import FedAvgSetup, StateDict, update_l2_norm
from federase.ml.training.checkpoint import load_checkpoint
from federase.ml.unlearning.baselines import (
    ModelFactory,
    UnlearnedModel,
    UnlearningCost,
    checkpoint_bytes,
    model_bytes,
)
from federase.ml.unlearning.probe import DistanceProbe
from federase.ml.unlearning.repair import RepairSettings, repair, validation_accuracy

__all__ = [
    "Calibration",
    "FedEraseSettings",
    "accumulated_delta",
    "apply_scales",
    "calibrate",
    "fed_erase",
    "group_norms",
    "layer_groups",
]


def _list_to_tuple(value: Any) -> Any:
    """YAML has no tuples; strict mode would reject a list (elements stay strict)."""
    return tuple(value) if isinstance(value, list) else value


class FedEraseSettings(StrictModel):
    """Line-search grid of per-layer scales and the allowed validation accuracy drop."""

    scale_grid: Annotated[tuple[float, ...], BeforeValidator(_list_to_tuple)] = Field(
        min_length=2, max_length=50
    )
    max_val_accuracy_drop: float = Field(ge=0, le=1)

    @field_validator("scale_grid")
    @classmethod
    def _grid(cls, grid: tuple[float, ...]) -> tuple[float, ...]:
        if any(not 0 <= s <= 1 for s in grid) or len(set(grid)) != len(grid) or 0 not in grid:
            raise ValueError("scale_grid must hold distinct values in [0, 1], including 0")
        return grid


def layer_groups(state: Mapping[str, Tensor]) -> list[tuple[str, list[str]]]:
    """Floating-point entries grouped by module, ordered from the output to the input."""
    groups: dict[str, list[str]] = {}
    for key, value in state.items():
        if value.is_floating_point():
            groups.setdefault(key.rpartition(".")[0] or key, []).append(key)
    return list(reversed(groups.items()))


def accumulated_delta(
    repository: ContributionRepository, target: str
) -> tuple[StateDict, list[ContributionRecord]]:
    """``D = sum_t delta_{target,t}`` in float64, and the records it came from.

    Raises:
        ValueError: If no contribution of ``target`` is stored.
    """
    records = repository.records(client_id=target)
    if not records:
        raise ValueError(f"no stored contributions for {target}")
    total: StateDict = {}
    for record in records:
        for key, value in repository.load_delta(record).items():
            total[key] = total[key] + value.double() if key in total else value.double()
    return total, records


def apply_scales(
    final: Mapping[str, Tensor], delta: Mapping[str, Tensor], scales: Mapping[str, float]
) -> StateDict:
    """``w_T - s_l D_l`` for every layer ``l`` (entries without a delta are copied)."""
    out = {}
    for group, keys in layer_groups(final):
        for key in keys:
            if key in delta:
                updated = final[key].double() - scales.get(group, 0.0) * delta[key]
                out[key] = updated.to(final[key].dtype)
    return {key: out.get(key, value.clone()) for key, value in final.items()}


def group_norms(final: Mapping[str, Tensor], delta: Mapping[str, Tensor]) -> list[dict[str, Any]]:
    """L2 norm of ``delta`` per layer group, in line-search order (groups with a delta)."""
    out = []
    for group, keys in layer_groups(final):
        present = [key for key in keys if key in delta]
        if present:
            norm = math.sqrt(sum(float(delta[key].double().square().sum()) for key in present))
            out.append({"name": group, "l2_norm": norm})
    return out


@dataclass(frozen=True)
class Calibration:
    """Chosen per-layer scales, the line-search trace and the resulting weights."""

    scales: dict[str, float]
    steps: tuple[dict[str, Any], ...]
    val_accuracy_original: float
    val_accuracy_floor: float
    val_accuracy_naive: float
    val_accuracy_calibrated: float
    state: StateDict


def calibrate(
    final: Mapping[str, Tensor],
    delta: Mapping[str, Tensor],
    *,
    settings: FedEraseSettings,
    score: Callable[[Mapping[str, Tensor]], float],
    emitter: EventEmitter,
    probe: DistanceProbe | None = None,
) -> Calibration:
    """Greedy per-layer line search (see the module docstring).

    ``score`` must use only the remaining hospitals' validation data. With a
    ``probe``, each ``unlearn.step`` event also reports the distance of the
    weights chosen so far to the retrained reference.
    """
    groups = layer_groups(final)
    original = score(final)
    naive = score(apply_scales(final, delta, {group: 1.0 for group, _ in groups}))
    floor = original - settings.max_val_accuracy_drop
    grid = sorted(settings.scale_grid, reverse=True)
    scales = {group: 0.0 for group, _ in groups}
    current = original
    steps = []
    for group, keys in groups:
        if not any(key in delta for key in keys):
            continue
        tried = 0
        for scale in grid:
            tried += 1
            accuracy = (
                current
                if scale == 0
                else score(apply_scales(final, delta, {**scales, group: scale}))
            )
            if accuracy >= floor:
                scales[group], current = scale, accuracy
                break
        step: dict[str, Any] = {
            "layer": group,
            "scale": scales[group],
            "val_accuracy": current,
            "evaluations": tried,
            "val_accuracy_original": original,
            "val_accuracy_floor": floor,
        }
        if probe is not None:
            step.update(probe.measure(apply_scales(final, delta, scales)))
        steps.append(step)
        emitter.emit("unlearn.step", step)
    return Calibration(
        scales=scales,
        steps=tuple(steps),
        val_accuracy_original=original,
        val_accuracy_floor=floor,
        val_accuracy_naive=naive,
        val_accuracy_calibrated=current,
        state=apply_scales(final, delta, scales),
    )


def fed_erase(
    target: str,
    setup: FedAvgSetup,
    *,
    final_checkpoint: Path,
    repository: ContributionRepository,
    model_factory: ModelFactory,
    validation: Split,
    settings: FedEraseSettings,
    repair_settings: RepairSettings,
    repair_rounds: int,
    compress: bool,
    emitter: EventEmitter,
    seed_tags: Sequence[str] = ("fed_erase",),
    probe: DistanceProbe | None = None,
) -> UnlearnedModel:
    """Calibrated subtraction of ``target``'s stored deltas, then early-stopped repair.

    Args:
        target: Hospital to remove.
        setup: The original federation (the target's client is never used).
        final_checkpoint: The original final global checkpoint.
        repository: Stored contributions.
        model_factory: Builds fresh models of the original architecture.
        validation: Pooled validation data of the REMAINING hospitals only.
        settings: Line-search settings.
        repair_settings: Early-stopping settings.
        repair_rounds: Maximum repair rounds (from the policy).
        compress: Upload float16 updates during repair (from the policy).
        emitter: Receives influence, line-search and repair events.
        seed_tags: Extra parts for the repair seed (distinct per attempt).
        probe: Optional live distance to the retrained reference, added to the
            line-search and repair events (a measurement; it changes nothing).
    """
    started = time.perf_counter()
    final = load_checkpoint(final_checkpoint)
    delta, records = accumulated_delta(repository, target)
    delta_bytes = sum(r.delta.size_bytes for r in records if r.delta is not None)
    emitter.emit(
        "unlearn.influence_loaded",
        {
            "target": target,
            "records": len(records),
            "rounds": [r.round_index for r in records],
            "accumulated_delta_l2_norm": update_l2_norm(delta),
            "storage_bytes": delta_bytes,
            "layer_groups": group_norms(final.state_dict, delta),
        },
    )
    remaining = setup.without(target, renormalize=False)
    model = model_factory()

    def score(state: Mapping[str, Tensor]) -> float:
        model.load_state_dict(dict(state))
        return validation_accuracy(model, validation, remaining)

    calibration = calibrate(
        final.state_dict, delta, settings=settings, score=score, emitter=emitter, probe=probe
    )
    model.load_state_dict(calibration.state)
    per_model = model_bytes(final.state_dict)
    repaired = repair(
        model,
        remaining,
        max_rounds=repair_rounds,
        compress=compress,
        validation=validation,
        seed=derive_seed(setup.seed, "repair", *seed_tags),
        recovery_target=repair_settings.recovery_fraction * calibration.val_accuracy_original,
        emitter=emitter,
        label="fed_erase",
        per_model_bytes=per_model,
        probe=probe,
    )
    return UnlearnedModel(
        method="fed_erase",
        model=model,
        normalization=remaining.normalization,
        cost=UnlearningCost(
            wall_seconds=time.perf_counter() - started,
            rounds=repaired.rounds_run,
            bytes_communicated=repaired.bytes_communicated,
            storage_bytes=checkpoint_bytes(final_checkpoint) + delta_bytes,
        ),
        details={
            "subtracted_rounds": [r.round_index for r in records],
            "scales": calibration.scales,
            "line_search": list(calibration.steps),
            "val_accuracy_original": calibration.val_accuracy_original,
            "val_accuracy_floor": calibration.val_accuracy_floor,
            "val_accuracy_naive_subtraction": calibration.val_accuracy_naive,
            "val_accuracy_calibrated": calibration.val_accuracy_calibrated,
            "repair": repaired.to_dict(),
            "normalization_includes_target": setup.join_round(target) == 1,
        },
    )
