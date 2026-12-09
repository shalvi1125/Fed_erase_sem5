"""Live distance to the retrained reference, reported in progress events.

The measure is the one verification uses (``parameter_distance`` and its ratio
to ``||original - reference||``), measured against the same reference weights, so
the value reported after an attempt's last step equals the ratio its
verification later reports for the same weights. It is a progress signal, not a
verdict.
"""

from collections.abc import Mapping
from dataclasses import dataclass

from torch import Tensor

from federase.ml.unlearning.metrics import parameter_distance

__all__ = ["DistanceProbe"]


@dataclass(frozen=True)
class DistanceProbe:
    """Distance of intermediate weights to the retrained reference."""

    reference: Mapping[str, Tensor]
    original_distance: float

    def measure(self, state: Mapping[str, Tensor]) -> dict[str, float | None]:
        """``distance_to_reference`` and ``distance_ratio`` (None if the original equals it)."""
        distance = parameter_distance(state, self.reference)
        ratio = distance / self.original_distance if self.original_distance > 0 else None
        return {"distance_to_reference": distance, "distance_ratio": ratio}
