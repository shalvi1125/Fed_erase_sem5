"""Progress events of the unlearning pipeline.

Producers call :meth:`EventEmitter.emit` with an event type and a JSON-ready
payload (numbers, ids and hashes; never samples). :class:`ListEventEmitter`
keeps them in memory; a persistent emitter (database + SSE) implements the same
protocol later.
"""

import json
from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any, Final, Literal, Protocol, get_args

from federase.core.provenance import utc_now

__all__ = ["EVENT_TYPES", "Event", "EventEmitter", "EventType", "ListEventEmitter"]

EventType = Literal[
    "reference.round",
    "reference.ready",
    "verify.baseline",
    "policy.decided",
    "unlearn.influence_loaded",
    "unlearn.step",
    "repair.round",
    "verify.metrics",
    "escalation.triggered",
    "model.version_created",
    "rollback.round",
]
EVENT_TYPES: Final[frozenset[str]] = frozenset(get_args(EventType))


@dataclass(frozen=True)
class Event:
    """One emitted event: sequence number, type, UTC timestamp and payload."""

    seq: int
    type: EventType
    ts: str
    payload: dict[str, Any]

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return {"seq": self.seq, "type": self.type, "ts": self.ts, "payload": self.payload}


class EventEmitter(Protocol):
    """Receives progress events."""

    def emit(self, type: EventType, payload: Mapping[str, Any]) -> None:
        """Record one event."""


class ListEventEmitter:
    """Keeps events in a list, in emission order."""

    def __init__(self) -> None:
        """Start with no events."""
        self.events: list[Event] = []

    def emit(self, type: EventType, payload: Mapping[str, Any]) -> None:
        """Append an event after checking its type and that the payload is strict JSON.

        Raises:
            ValueError: On an unknown type or a payload that is not JSON-serialisable
                (including NaN/inf).
        """
        if type not in EVENT_TYPES:
            raise ValueError(f"unknown event type {type!r}")
        body = dict(payload)
        try:
            json.dumps(body, allow_nan=False)
        except (TypeError, ValueError) as exc:
            raise ValueError(f"{type}: payload is not strict JSON: {exc}") from exc
        self.events.append(Event(len(self.events) + 1, type, utc_now().isoformat(), body))

    def of_type(self, type: EventType) -> list[Event]:
        """Events of one type, in order."""
        return [event for event in self.events if event.type == type]
