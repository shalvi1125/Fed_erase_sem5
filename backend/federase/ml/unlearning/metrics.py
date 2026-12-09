"""Unlearning metrics, with their formulas (also in docs/influence.md).

Let R be the retrained reference, D_c the target's training samples (labels as
trained, canaries included), T the test split and k the canary label.

* Utility: accuracy and mean cross-entropy loss on T.
* Target accuracy: A(f) = mean_{(x, y) in D_c} [argmax f(x) = y].
* Forgetting gap: G(f) = A(f) - A(R). 0 = fits the target's data no better than
  a model that never saw it; > 0 = residual memorisation.
* Canary success: S(f) = mean over (x, y) in T with y != k of
  [argmax f(stamp(x)) = k]; canary gap = S(f) - S(R).
* Distance to reference: ||theta_f - theta_R||_2 over all floating entries.

These are measurements, not proofs of deletion.
"""

import math
from collections.abc import Mapping
from dataclasses import asdict, dataclass
from typing import Any

import torch
from torch import Tensor, nn

from federase.ml.datasets.canary import stamp_trigger
from federase.ml.datasets.medmnist_loader import Normalization, Split, iterate_batches
from federase.ml.training.evaluator import evaluate

__all__ = ["UnlearningMetrics", "canary_success_rate", "measure", "parameter_distance"]


@dataclass(frozen=True)
class UnlearningMetrics:
    """Every metric of one model, relative to the reference."""

    test_accuracy: float
    test_loss: float
    target_accuracy: float
    forgetting_gap: float
    canary_success: float | None
    canary_gap: float | None
    distance_to_reference: float

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return asdict(self)


def parameter_distance(a: Mapping[str, Tensor], b: Mapping[str, Tensor]) -> float:
    """``||a - b||_2`` over floating-point entries, accumulated in float64."""
    return math.sqrt(
        sum(
            float((a[k].detach().cpu().double() - b[k].detach().cpu().double()).square().sum())
            for k in a
            if a[k].is_floating_point()
        )
    )


@torch.no_grad()
def canary_success_rate(
    model: nn.Module,
    split: Split,
    *,
    label: int,
    normalization: Normalization,
    device: torch.device,
    batch_size: int = 1024,
) -> float:
    """S(f): share of stamped images (true label != ``label``) classified as ``label``."""
    keep = split.labels != label
    stamped = Split(stamp_trigger(split.images[keep]), split.labels[keep])
    model.eval()
    hits = 0
    for inputs, _ in iterate_batches(
        stamped, batch_size=batch_size, normalization=normalization, device=device
    ):
        hits += int((model(inputs).argmax(dim=1) == label).sum())
    return hits / len(stamped)


def measure(
    models: Mapping[str, tuple[nn.Module, Normalization]],
    *,
    reference: str,
    target: Split,
    test: Split,
    num_classes: int,
    canary_label: int | None,
    device: torch.device,
    batch_size: int = 1024,
) -> dict[str, UnlearningMetrics]:
    """Compute :class:`UnlearningMetrics` for every model against ``models[reference]``."""
    raw: dict[str, dict[str, Any]] = {}
    for name, (model, normalization) in models.items():
        kwargs: dict[str, Any] = {
            "num_classes": num_classes,
            "normalization": normalization,
            "device": device,
            "batch_size": batch_size,
        }
        test_result = evaluate(model, test, **kwargs)
        raw[name] = {
            "test_accuracy": test_result.accuracy,
            "test_loss": test_result.loss,
            "target_accuracy": evaluate(model, target, **kwargs).accuracy,
            "canary_success": None
            if canary_label is None
            else canary_success_rate(
                model,
                test,
                label=canary_label,
                normalization=normalization,
                device=device,
                batch_size=batch_size,
            ),
            "state": model.state_dict(),
        }
    ref = raw[reference]
    return {
        name: UnlearningMetrics(
            test_accuracy=values["test_accuracy"],
            test_loss=values["test_loss"],
            target_accuracy=values["target_accuracy"],
            forgetting_gap=values["target_accuracy"] - ref["target_accuracy"],
            canary_success=values["canary_success"],
            canary_gap=None
            if values["canary_success"] is None
            else values["canary_success"] - ref["canary_success"],
            distance_to_reference=parameter_distance(values["state"], ref["state"]),
        )
        for name, values in raw.items()
    }
