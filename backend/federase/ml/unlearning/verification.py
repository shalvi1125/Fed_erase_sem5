"""Verification: the Prompt 2 metrics against the retrained reference, plus YAML thresholds.

Checks (all must pass; thresholds from the policy YAML):

* ``utility``: acc_T(R) - acc_T(f) <= max_utility_drop
* ``forgetting``: |A(f) - A(R)| <= max_forgetting_gap (residual memorisation and
  over-forgetting both fail: an unusually low accuracy on the target's data is
  itself a signal that it was in training)
* ``canary`` (only with canaries): S(f) - S(R) <= max_canary_gap
* ``distance``: ||f - R|| / ||original - R|| <= max_distance_ratio (the share of
  the original's distance to the reference that remains)

Passing means the measured behaviour is within the configured tolerances of a
model that never saw the target. It is not a proof that the data was deleted.
"""

from dataclasses import dataclass
from typing import Any

from pydantic import Field

from federase.core.config import StrictModel
from federase.ml.unlearning.metrics import ModelEvaluation, UnlearningMetrics, compare

__all__ = ["Check", "VerificationResult", "VerificationThresholds", "verify"]


class VerificationThresholds(StrictModel):
    """Pass/fail thresholds (see module docstring)."""

    max_utility_drop: float = Field(ge=-1, le=1)
    max_forgetting_gap: float = Field(ge=0, le=1)
    max_canary_gap: float = Field(ge=0, le=1)
    max_distance_ratio: float = Field(ge=0, le=100)


@dataclass(frozen=True)
class Check:
    """One threshold check."""

    name: str
    value: float | None
    threshold: float
    passed: bool
    rule: str

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {
            "name": self.name,
            "value": self.value,
            "threshold": self.threshold,
            "passed": self.passed,
            "rule": self.rule,
        }


@dataclass(frozen=True)
class VerificationResult:
    """All checks of one candidate and the metrics they were computed from."""

    passed: bool
    checks: tuple[Check, ...]
    metrics: UnlearningMetrics
    distance_ratio: float | None

    @property
    def failed(self) -> tuple[str, ...]:
        """Names of the failed checks."""
        return tuple(check.name for check in self.checks if not check.passed)

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {
            "passed": self.passed,
            "failed": list(self.failed),
            "checks": [check.to_dict() for check in self.checks],
            "metrics": self.metrics.to_dict(),
            "distance_ratio": self.distance_ratio,
        }


def verify(
    candidate: ModelEvaluation,
    reference: ModelEvaluation,
    *,
    original_distance: float,
    thresholds: VerificationThresholds,
) -> VerificationResult:
    """Apply the thresholds to ``candidate`` measured against ``reference``.

    Args:
        candidate: Evaluation of the unlearned model.
        reference: Evaluation of the retrained reference.
        original_distance: ||original - reference||, the scale for the distance check.
        thresholds: Pass/fail thresholds.
    """
    metrics = compare(candidate, reference)
    distance = metrics.distance_to_reference
    if original_distance > 0:
        ratio: float | None = distance / original_distance
        distance_ok = ratio is not None and ratio <= thresholds.max_distance_ratio
    else:  # the original already equals the reference; only an identical model passes
        ratio = 0.0 if distance == 0 else None
        distance_ok = distance == 0
    checks = [
        Check(
            "utility",
            metrics.utility_drop,
            thresholds.max_utility_drop,
            metrics.utility_drop <= thresholds.max_utility_drop,
            "acc(reference) - acc(candidate) <= threshold",
        ),
        Check(
            "forgetting",
            metrics.forgetting_gap,
            thresholds.max_forgetting_gap,
            abs(metrics.forgetting_gap) <= thresholds.max_forgetting_gap,
            "|target_acc(candidate) - target_acc(reference)| <= threshold",
        ),
    ]
    if metrics.canary_gap is not None:
        checks.append(
            Check(
                "canary",
                metrics.canary_gap,
                thresholds.max_canary_gap,
                metrics.canary_gap <= thresholds.max_canary_gap,
                "canary(candidate) - canary(reference) <= threshold",
            )
        )
    checks.append(
        Check(
            "distance",
            ratio,
            thresholds.max_distance_ratio,
            distance_ok,
            "||candidate - reference|| / ||original - reference|| <= threshold",
        )
    )
    return VerificationResult(all(c.passed for c in checks), tuple(checks), metrics, ratio)
