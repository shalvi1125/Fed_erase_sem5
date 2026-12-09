"""Unlearning metrics, with their formulas (also in docs/influence.md).

Let R be the retrained reference, D_c the target's training samples (labels as
trained, canaries included), T the test split and k the canary label.

* Utility: accuracy and mean cross-entropy loss on T; utility drop =
  acc_T(R) - acc_T(f) (> 0 = worse than the reference).
* Target accuracy: A(f) = mean_{(x, y) in D_c} [argmax f(x) = y].
* Forgetting gap: G(f) = A(f) - A(R). 0 = fits the target's data no better than
  a model that never saw it; > 0 = residual memorisation; < 0 = over-forgetting.
* Canary success: S(f) = mean over (x, y) in T with y != k of
  [argmax f(stamp(x)) = k]; canary gap = S(f) - S(R).
* Distance to reference: ||theta_f - theta_R||_2 over all floating entries.

The target's data is used here only as an evaluation harness, never by an
unlearning method. These are measurements, not proofs of deletion.
"""

import math
from collections.abc import Callable, Mapping
from dataclasses import asdict, dataclass, field
from typing import Any

import torch
from torch import Tensor, nn

from federase.ml.datasets.canary import stamp_trigger
from federase.ml.datasets.medmnist_loader import Normalization, Split, iterate_batches
from federase.ml.training.evaluator import evaluate

__all__ = [
    "Evaluator",
    "ModelEvaluation",
    "UnlearningMetrics",
    "canary_success_rate",
    "compare",
    "evaluation_harness",
    "measure",
    "parameter_distance",
]


@dataclass(frozen=True)
class ModelEvaluation:
    """One model's raw measurements (and a CPU copy of its weights for distances)."""

    test_accuracy: float
    test_loss: float
    target_accuracy: float
    canary_success: float | None
    state: dict[str, Tensor] = field(repr=False, compare=False)

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation (weights excluded)."""
        return {
            "test_accuracy": self.test_accuracy,
            "test_loss": self.test_loss,
            "target_accuracy": self.target_accuracy,
            "canary_success": self.canary_success,
        }


Evaluator = Callable[[nn.Module, Normalization], ModelEvaluation]
"""Evaluates a model (with the normalisation it expects) on the fixed harness."""


@dataclass(frozen=True)
class UnlearningMetrics:
    """Every metric of one model, relative to the reference."""

    test_accuracy: float
    test_loss: float
    utility_drop: float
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


def evaluation_harness(
    *,
    target: Split,
    test: Split,
    num_classes: int,
    canary_label: int | None,
    device: torch.device,
    batch_size: int = 1024,
) -> Evaluator:
    """An :data:`Evaluator` over the target's training data and the test split."""

    def run(model: nn.Module, normalization: Normalization) -> ModelEvaluation:
        kwargs: dict[str, Any] = {
            "num_classes": num_classes,
            "normalization": normalization,
            "device": device,
            "batch_size": batch_size,
        }
        test_result = evaluate(model, test, **kwargs)
        canary = None
        if canary_label is not None:
            canary = canary_success_rate(
                model,
                test,
                label=canary_label,
                normalization=normalization,
                device=device,
                batch_size=batch_size,
            )
        return ModelEvaluation(
            test_accuracy=test_result.accuracy,
            test_loss=test_result.loss,
            target_accuracy=evaluate(model, target, **kwargs).accuracy,
            canary_success=canary,
            state={k: v.detach().cpu().clone() for k, v in model.state_dict().items()},
        )

    return run


def compare(candidate: ModelEvaluation, reference: ModelEvaluation) -> UnlearningMetrics:
    """:class:`UnlearningMetrics` of ``candidate`` relative to ``reference``."""
    canary_gap = None
    if candidate.canary_success is not None and reference.canary_success is not None:
        canary_gap = candidate.canary_success - reference.canary_success
    return UnlearningMetrics(
        test_accuracy=candidate.test_accuracy,
        test_loss=candidate.test_loss,
        utility_drop=reference.test_accuracy - candidate.test_accuracy,
        target_accuracy=candidate.target_accuracy,
        forgetting_gap=candidate.target_accuracy - reference.target_accuracy,
        canary_success=candidate.canary_success,
        canary_gap=canary_gap,
        distance_to_reference=parameter_distance(candidate.state, reference.state),
    )


def measure(
    models: Mapping[str, tuple[nn.Module, Normalization]],
    *,
    reference: str,
    evaluator: Evaluator,
) -> dict[str, UnlearningMetrics]:
    """Compute :class:`UnlearningMetrics` for every model against ``models[reference]``."""
    evaluations = {name: evaluator(model, norm) for name, (model, norm) in models.items()}
    return {name: compare(ev, evaluations[reference]) for name, ev in evaluations.items()}
