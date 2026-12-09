"""Rule-based unlearning policy: which strategy to try next, and how.

These are configurable heuristics, not a proven-optimal controller. Every
threshold comes from the validated policy YAML; the only fixed structure is
the escalation ladder itself (cheapest first):

    fed_erase -> extra_repair -> rollback -> retrain

Inputs: the bottleneck resource conditions of the hospitals that would do the
work, the request's urgency, the strategies already attempted and the checks
that failed in the last verification. Output: a :class:`PolicyDecision` with
the strategy, repair rounds, compression flag and the reason codes that led
to it (so every decision is explainable and auditable).
"""

from collections.abc import Collection, Sequence
from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Final, Literal

from pydantic import Field

from federase.core.config import StrictModel, Urgency
from federase.ml.resources.simulator import FederationConditions

__all__ = [
    "LADDER",
    "PolicyDecision",
    "PolicyThresholds",
    "Reason",
    "RepairRoundsByUrgency",
    "Strategy",
    "decide",
]

Strategy = Literal["fed_erase", "extra_repair", "rollback", "retrain"]
LADDER: Final[tuple[Strategy, ...]] = ("fed_erase", "extra_repair", "rollback", "retrain")
REPAIRING: Final = frozenset({"fed_erase", "extra_repair"})


class Reason(StrEnum):
    """Reason codes attached to policy decisions."""

    FIRST_RUNG = "FIRST_RUNG_FED_ERASE"
    URGENCY_LOW = "URGENCY_LOW"
    URGENCY_NORMAL = "URGENCY_NORMAL"
    URGENCY_HIGH = "URGENCY_HIGH"
    LOW_COMPUTE = "LOW_COMPUTE"
    LOW_MEMORY = "LOW_MEMORY"
    LOW_BATTERY = "LOW_BATTERY"
    HIGH_LATENCY = "HIGH_LATENCY"
    LOW_RELIABILITY = "LOW_RELIABILITY"
    REPAIR_ROUNDS_CAPPED = "REPAIR_ROUNDS_CAPPED"
    LOW_BANDWIDTH_COMPRESS = "LOW_BANDWIDTH_COMPRESS"
    FAILED_UTILITY = "FAILED_UTILITY"
    FAILED_FORGETTING = "FAILED_FORGETTING"
    FAILED_CANARY = "FAILED_CANARY"
    FAILED_DISTANCE = "FAILED_DISTANCE"
    EXTRA_REPAIR = "ESCALATE_EXTRA_REPAIR"
    DISTANCE_SKIPS_REPAIR = "DISTANCE_FAILURE_SKIPS_REPAIR"
    ROLLBACK_AVAILABLE = "ESCALATE_ROLLBACK"
    ROLLBACK_UNAVAILABLE = "ROLLBACK_UNAVAILABLE_TARGET_IS_FOUNDER"
    RETRAIN = "ESCALATE_FULL_RETRAIN"
    EXACT_REPLAY = "EXACT_REPLAY_UNCOMPRESSED"
    LADDER_EXHAUSTED = "LADDER_EXHAUSTED"


class RepairRoundsByUrgency(StrictModel):
    """Maximum FedErase repair rounds per urgency level."""

    low: int = Field(ge=0, le=100)
    normal: int = Field(ge=0, le=100)
    high: int = Field(ge=0, le=100)


class PolicyThresholds(StrictModel):
    """Every number the policy uses.

    A remaining hospital below a ``min_*`` threshold (or above ``max_latency_ms``)
    counts as constrained.
    """

    repair_rounds: RepairRoundsByUrgency
    extra_repair_rounds: int = Field(ge=1, le=100)
    constrained_max_repair_rounds: int = Field(ge=1, le=100)
    min_compute: float = Field(ge=0)
    min_memory_gb: float = Field(ge=0)
    min_battery: float = Field(ge=0, le=1)
    max_latency_ms: float = Field(ge=0)
    min_reliability: float = Field(ge=0, le=1)
    min_bandwidth_mbps: float = Field(ge=0)


@dataclass(frozen=True)
class PolicyDecision:
    """The next strategy (None = ladder exhausted) and how to run it."""

    strategy: Strategy | None
    repair_rounds: int
    compress: bool
    reason_codes: tuple[str, ...]

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {
            "strategy": self.strategy,
            "repair_rounds": self.repair_rounds,
            "compress": self.compress,
            "reason_codes": list(self.reason_codes),
        }


def _constraints(conditions: FederationConditions, t: PolicyThresholds) -> list[Reason]:
    found = []
    if conditions.compute < t.min_compute:
        found.append(Reason.LOW_COMPUTE)
    if conditions.memory_gb < t.min_memory_gb:
        found.append(Reason.LOW_MEMORY)
    if conditions.battery is not None and conditions.battery < t.min_battery:
        found.append(Reason.LOW_BATTERY)
    if conditions.latency_ms > t.max_latency_ms:
        found.append(Reason.HIGH_LATENCY)
    if conditions.reliability < t.min_reliability:
        found.append(Reason.LOW_RELIABILITY)
    return found


_FAILED: Final = {
    "utility": Reason.FAILED_UTILITY,
    "forgetting": Reason.FAILED_FORGETTING,
    "canary": Reason.FAILED_CANARY,
    "distance": Reason.FAILED_DISTANCE,
}


def _next_rung(
    attempted: Sequence[Strategy], failed: Collection[str], rollback_available: bool
) -> tuple[Strategy | None, list[Reason]]:
    reasons = [_FAILED[name] for name in sorted(failed) if name in _FAILED]
    start = LADDER.index(attempted[-1]) + 1
    for rung in LADDER[start:]:
        if rung == "extra_repair":
            if "fed_erase" not in attempted:
                continue
            if "distance" in failed:  # more FedAvg rounds rarely move back towards the reference
                reasons.append(Reason.DISTANCE_SKIPS_REPAIR)
                continue
            return rung, [*reasons, Reason.EXTRA_REPAIR]
        if rung == "rollback":
            if not rollback_available:
                reasons.append(Reason.ROLLBACK_UNAVAILABLE)
                continue
            return rung, [*reasons, Reason.ROLLBACK_AVAILABLE]
        if rung == "retrain":
            return rung, [*reasons, Reason.RETRAIN]
    return None, [*reasons, Reason.LADDER_EXHAUSTED]


def decide(
    conditions: FederationConditions,
    urgency: Urgency,
    thresholds: PolicyThresholds,
    *,
    attempted: Sequence[Strategy] = (),
    last_failed: Collection[str] | None = None,
    rollback_available: bool,
) -> PolicyDecision:
    """Pick the next rung of the ladder and its settings.

    Args:
        conditions: Bottleneck resources of the remaining (non-target) hospitals.
        urgency: Urgency of the deletion request.
        thresholds: Policy thresholds from the policy YAML.
        attempted: Strategies already tried, in order.
        last_failed: Names of the checks that failed in the last verification
            (``utility``, ``forgetting``, ``canary``, ``distance``); required
            when ``attempted`` is not empty.
        rollback_available: Whether a checkpoint from before the target joined exists.

    Raises:
        ValueError: If ``attempted`` is not a prefix-ordered subset of the ladder
            or ``last_failed`` is missing after an attempt.
    """
    if list(attempted) != sorted(attempted, key=LADDER.index) or len(set(attempted)) != len(
        attempted
    ):
        raise ValueError(f"attempted strategies must follow the ladder order: {attempted}")
    if not attempted:
        strategy: Strategy | None = "fed_erase"
        reasons: list[Reason] = [Reason.FIRST_RUNG]
    else:
        if last_failed is None:
            raise ValueError("last_failed is required after an attempt")
        strategy, reasons = _next_rung(attempted, last_failed, rollback_available)
    if strategy is None:
        return PolicyDecision(None, 0, False, tuple(reasons))
    if strategy not in REPAIRING:
        return PolicyDecision(strategy, 0, False, (*reasons, Reason.EXACT_REPLAY))

    if strategy == "fed_erase":
        rounds = getattr(thresholds.repair_rounds, urgency)
        reasons.append(Reason(f"URGENCY_{urgency.upper()}"))
    else:
        rounds = thresholds.extra_repair_rounds
    constraints = _constraints(conditions, thresholds)
    if constraints:
        reasons.extend(constraints)
        if rounds > thresholds.constrained_max_repair_rounds:
            rounds = thresholds.constrained_max_repair_rounds
            reasons.append(Reason.REPAIR_ROUNDS_CAPPED)
    compress = conditions.bandwidth_mbps < thresholds.min_bandwidth_mbps
    if compress:
        reasons.append(Reason.LOW_BANDWIDTH_COMPRESS)
    return PolicyDecision(strategy, rounds, compress, tuple(reasons))
