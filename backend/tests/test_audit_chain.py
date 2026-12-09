"""Prompt 4: the audit log is append-only and tampering is located by the hash chain.

Tampering needs the trigger disabled (only the table owner can), so these tests
use their own scratch database rather than the shared test database.
"""

from collections.abc import Iterator

import pytest
from conftest import create_scratch_database, drop_scratch_database
from sqlalchemy import Engine, select, text
from sqlalchemy.exc import DBAPIError

from federase.core.config import Settings
from federase.db.audit import append_audit, entry_hash, payload_hash, verify_chain
from federase.db.engine import create_db_engine
from federase.db.models import AuditLog
from federase.db.session import SessionFactory, make_session_factory, transaction

pytestmark = pytest.mark.integration


@pytest.fixture
def chain(service_settings: Settings) -> Iterator[tuple[Engine, SessionFactory, list[int]]]:
    """A scratch database holding a five-entry audit chain."""
    settings = create_scratch_database(service_settings, "federase_audit")
    engine = create_db_engine(settings)
    factory = make_session_factory(engine)
    with transaction(factory) as session:
        ids = [append_audit(session, "test.event", payload={"i": i}).id for i in range(5)]
    try:
        yield engine, factory, ids
    finally:
        engine.dispose()
        drop_scratch_database(settings)


def _tamper(engine: Engine, sql: str, **params: object) -> None:
    """Run ``sql`` with the append-only trigger disabled, as a malicious owner could."""
    with engine.begin() as connection:
        connection.execute(text("ALTER TABLE audit_log DISABLE TRIGGER audit_log_no_update_delete"))
        connection.execute(text(sql), params)
        connection.execute(text("ALTER TABLE audit_log ENABLE TRIGGER audit_log_no_update_delete"))


@pytest.mark.parametrize(
    "statement",
    ["UPDATE audit_log SET action = 'x'", "DELETE FROM audit_log", "TRUNCATE audit_log"],
)
def test_update_delete_and_truncate_are_blocked(
    chain: tuple[Engine, SessionFactory, list[int]], statement: str
) -> None:
    engine, factory, _ = chain
    with pytest.raises(DBAPIError, match="append-only"), engine.begin() as connection:
        connection.execute(text(statement))
    with factory() as session:
        result = verify_chain(session)
    assert result.ok
    assert result.checked == 5


def test_payload_edit_is_located(chain: tuple[Engine, SessionFactory, list[int]]) -> None:
    engine, factory, ids = chain
    _tamper(engine, "UPDATE audit_log SET payload = '{\"i\": 99}' WHERE id = :id", id=ids[2])
    with factory() as session:
        result = verify_chain(session)
    assert not result.ok
    assert result.checked == 3
    assert result.first_broken == {
        "id": ids[2],
        "action": "test.event",
        "reason": "payload does not match payload_hash",
    }


def test_field_edit_is_located(chain: tuple[Engine, SessionFactory, list[int]]) -> None:
    engine, factory, ids = chain
    _tamper(engine, "UPDATE audit_log SET actor_role = 'platform_admin' WHERE id = :id", id=ids[1])
    with factory() as session:
        result = verify_chain(session)
    assert result.first_broken is not None
    assert (result.first_broken["id"], result.first_broken["reason"]) == (
        ids[1],
        "stored fields do not match hash",
    )


def test_consistent_rewrite_breaks_the_next_link(
    chain: tuple[Engine, SessionFactory, list[int]],
) -> None:
    """Rewriting an entry *with* fresh hashes is caught by its successor's prev_hash."""
    engine, factory, ids = chain
    with factory() as session:
        row = session.scalars(select(AuditLog).where(AuditLog.id == ids[2])).one()
        forged_payload = {"i": 99}
        forged_payload_hash = payload_hash(forged_payload)
        forged_hash = entry_hash(
            ts=row.ts,
            actor_id=row.actor_id,
            actor_role=row.actor_role,
            tenant_id=row.tenant_id,
            action=row.action,
            target_type=row.target_type,
            target_id=row.target_id,
            payload_hash=forged_payload_hash,
            prev_hash=row.prev_hash,
        )
    _tamper(
        engine,
        "UPDATE audit_log SET payload = '{\"i\": 99}', payload_hash = :p, hash = :h WHERE id = :id",
        p=forged_payload_hash,
        h=forged_hash,
        id=ids[2],
    )
    with factory() as session:
        result = verify_chain(session)
    assert result.first_broken is not None
    assert result.first_broken["id"] == ids[3]
    assert result.first_broken["reason"] == "prev_hash does not match the previous entry's hash"


def test_deleted_entry_is_located(chain: tuple[Engine, SessionFactory, list[int]]) -> None:
    engine, factory, ids = chain
    _tamper(engine, "DELETE FROM audit_log WHERE id = :id", id=ids[1])
    with factory() as session:
        result = verify_chain(session)
    assert result.first_broken is not None
    assert result.first_broken["id"] == ids[2]
