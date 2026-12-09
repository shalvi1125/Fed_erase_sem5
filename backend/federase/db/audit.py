"""Append-only, SHA-256 hash-chained audit log.

Each entry stores ``payload_hash = SHA-256(canonical JSON of payload)`` and

    hash = SHA-256(canonical JSON of {ts, actor_id, actor_role, tenant_id, action,
                                       target_type, target_id, payload_hash, prev_hash})

where ``prev_hash`` is the previous entry's ``hash`` (64 zeros for the first).
Appends take a transaction-scoped advisory lock, so the chain stays linear under
concurrency. A database trigger rejects UPDATE, DELETE and TRUNCATE.

This makes tampering *evident*, not impossible: a database owner can disable
the trigger and rewrite rows, and :func:`verify_chain` then reports the first
entry whose stored values no longer match. Rewriting the whole tail
consistently would need the attacker to recompute every later hash; anchoring
the head hash outside the database (not done here) would catch that too.
"""

import hashlib
import json
import uuid
from dataclasses import asdict, dataclass
from datetime import UTC, datetime
from typing import Any, Final

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from federase.db.models import AuditLog

__all__ = ["GENESIS_HASH", "ChainVerification", "append_audit", "entry_hash", "verify_chain"]

GENESIS_HASH: Final = "0" * 64
_LOCK_KEY: Final = 0x4645_4445_5241_5345  # "FEDERASE"


def _canonical(value: Any) -> bytes:
    return json.dumps(
        value, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False
    ).encode("ascii")


def payload_hash(payload: dict[str, Any]) -> str:
    """SHA-256 of the payload's canonical JSON."""
    return hashlib.sha256(_canonical(payload)).hexdigest()


def _ts_text(ts: datetime) -> str:
    return ts.astimezone(UTC).isoformat(timespec="microseconds")


def entry_hash(
    *,
    ts: datetime,
    actor_id: uuid.UUID | None,
    actor_role: str | None,
    tenant_id: uuid.UUID | None,
    action: str,
    target_type: str | None,
    target_id: str | None,
    payload_hash: str,
    prev_hash: str,
) -> str:
    """The chained hash of one entry (see module docstring)."""
    fields = {
        "ts": _ts_text(ts),
        "actor_id": None if actor_id is None else str(actor_id),
        "actor_role": actor_role,
        "tenant_id": None if tenant_id is None else str(tenant_id),
        "action": action,
        "target_type": target_type,
        "target_id": target_id,
        "payload_hash": payload_hash,
        "prev_hash": prev_hash,
    }
    return hashlib.sha256(_canonical(fields)).hexdigest()


def append_audit(
    session: Session,
    action: str,
    *,
    actor_id: uuid.UUID | None = None,
    actor_role: str | None = None,
    tenant_id: uuid.UUID | None = None,
    target_type: str | None = None,
    target_id: object | None = None,
    payload: dict[str, Any] | None = None,
) -> AuditLog:
    """Append one entry in ``session``'s transaction (committed with the action it records).

    ``payload`` must be small, JSON-serialisable and free of secrets or raw data.
    """
    session.execute(select(func.pg_advisory_xact_lock(_LOCK_KEY)))
    prev = session.scalar(select(AuditLog.hash).order_by(AuditLog.id.desc()).limit(1))
    body = dict(payload or {})
    digest = payload_hash(body)
    ts = datetime.now(UTC)
    target = None if target_id is None else str(target_id)
    entry = AuditLog(
        ts=ts,
        actor_id=actor_id,
        actor_role=actor_role,
        tenant_id=tenant_id,
        action=action,
        target_type=target_type,
        target_id=target,
        payload=body,
        payload_hash=digest,
        prev_hash=prev or GENESIS_HASH,
        hash=entry_hash(
            ts=ts,
            actor_id=actor_id,
            actor_role=actor_role,
            tenant_id=tenant_id,
            action=action,
            target_type=target_type,
            target_id=target,
            payload_hash=digest,
            prev_hash=prev or GENESIS_HASH,
        ),
    )
    session.add(entry)
    session.flush()
    return entry


@dataclass(frozen=True)
class ChainVerification:
    """Result of :func:`verify_chain`; ``first_broken`` is None when the chain is intact."""

    ok: bool
    checked: int
    head_hash: str
    first_broken: dict[str, Any] | None

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return asdict(self)


def _problem(entry: AuditLog, previous: str) -> str | None:
    """Why ``entry`` breaks the chain after ``previous``, or None if it is intact."""
    if entry.prev_hash != previous:
        return "prev_hash does not match the previous entry's hash"
    if payload_hash(entry.payload) != entry.payload_hash:
        return "payload does not match payload_hash"
    recomputed = entry_hash(
        ts=entry.ts,
        actor_id=entry.actor_id,
        actor_role=entry.actor_role,
        tenant_id=entry.tenant_id,
        action=entry.action,
        target_type=entry.target_type,
        target_id=entry.target_id,
        payload_hash=entry.payload_hash,
        prev_hash=entry.prev_hash,
    )
    return None if recomputed == entry.hash else "stored fields do not match hash"


def verify_chain(session: Session, *, batch_size: int = 1000) -> ChainVerification:
    """Recompute every entry in id order and return the first broken link, if any."""
    previous = GENESIS_HASH
    checked = 0
    query = select(AuditLog).order_by(AuditLog.id).execution_options(yield_per=batch_size)
    with session.execute(query) as rows:  # closes the server-side cursor on early return
        for entry in rows.scalars():
            checked += 1
            problem = _problem(entry, previous)
            if problem is not None:
                return ChainVerification(
                    ok=False,
                    checked=checked,
                    head_hash=previous,
                    first_broken={"id": entry.id, "action": entry.action, "reason": problem},
                )
            previous = entry.hash
    return ChainVerification(ok=True, checked=checked, head_hash=previous, first_broken=None)
