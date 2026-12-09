"""Model evaluation: loss, accuracy and per-class accuracy on a split."""

from dataclasses import dataclass
from typing import Any

import torch
from torch import nn
from torch.nn import functional

from federase.ml.datasets.medmnist_loader import Normalization, Split, iterate_batches

__all__ = ["EvalResult", "evaluate"]


@dataclass(frozen=True)
class EvalResult:
    """Metrics of one model on one split. ``None`` per-class accuracy = class absent."""

    loss: float
    accuracy: float
    num_samples: int
    per_class_accuracy: tuple[float | None, ...]
    per_class_count: tuple[int, ...]

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {
            "loss": self.loss,
            "accuracy": self.accuracy,
            "num_samples": self.num_samples,
            "per_class_accuracy": list(self.per_class_accuracy),
            "per_class_count": list(self.per_class_count),
        }


@torch.no_grad()
def evaluate(
    model: nn.Module,
    split: Split,
    *,
    num_classes: int,
    normalization: Normalization,
    device: torch.device,
    batch_size: int = 1024,
) -> EvalResult:
    """Evaluate ``model`` in eval mode (dropout off) over the whole split."""
    model.eval()
    loss_sum = 0.0
    correct = torch.zeros(num_classes, dtype=torch.int64)
    count = torch.zeros(num_classes, dtype=torch.int64)
    for inputs, targets in iterate_batches(
        split, batch_size=batch_size, normalization=normalization, device=device
    ):
        logits = model(inputs)
        loss_sum += float(functional.cross_entropy(logits, targets, reduction="sum"))
        hits = (logits.argmax(dim=1) == targets).cpu()
        labels = targets.cpu()
        count += torch.bincount(labels, minlength=num_classes)
        correct += torch.bincount(labels[hits], minlength=num_classes)
    total = int(count.sum())
    if total == 0:
        raise ValueError("cannot evaluate on an empty split")
    return EvalResult(
        loss=loss_sum / total,
        accuracy=int(correct.sum()) / total,
        num_samples=total,
        per_class_accuracy=tuple(
            int(c) / int(n) if int(n) else None for c, n in zip(correct, count, strict=True)
        ),
        per_class_count=tuple(int(n) for n in count),
    )
