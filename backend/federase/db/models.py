"""SQLAlchemy models of the platform (PostgreSQL). Migrations: ``db/migrations``.

Tenancy: a hospital is a tenant. Rows that belong to one carry ``hospital_id``;
the API filters every query by it (see ``api/deps/auth.py``). Status columns are
strings with CHECK constraints so migrations stay plain SQL.
"""

import uuid
from datetime import UTC, datetime
from typing import Any, Final

from sqlalchemy import (
    JSON,
    BigInteger,
    Boolean,
    CheckConstraint,
    DateTime,
    Float,
    ForeignKey,
    Identity,
    Index,
    Integer,
    MetaData,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

__all__ = [
    "ACTIVE_DELETION_STATUSES",
    "DELETION_STATUSES",
    "JOB_STATUSES",
    "JOB_TYPES",
    "ROLES",
    "AccessRequest",
    "AuditLog",
    "Base",
    "ContributionRow",
    "DeletionRequest",
    "Hospital",
    "Invitation",
    "Job",
    "JobEvent",
    "MfaSecret",
    "ModelVersionRow",
    "RefreshToken",
    "User",
]

ROLES: Final = ("platform_admin", "hospital_admin", "auditor")
JOB_TYPES: Final = ("fl_training", "unlearn")
JOB_STATUSES: Final = ("queued", "running", "succeeded", "failed")
DELETION_STATUSES: Final = (
    "draft",
    "submitted",
    "approved",
    "rejected",
    "running",
    "completed",
    "failed",
)
ACTIVE_DELETION_STATUSES: Final = ("draft", "submitted", "approved", "running")
VERSION_STATUSES: Final = ("active", "superseded", "rejected")

_JSON = JSON().with_variant(JSONB(), "postgresql")


def _in(column: str, values: tuple[str, ...]) -> str:
    return f"{column} IN ({', '.join(repr(v) for v in values)})"


def _now() -> datetime:
    return datetime.now(UTC)


def _ts(*, nullable: bool = False) -> Any:
    return mapped_column(DateTime(timezone=True), nullable=nullable)


def _created() -> Any:
    return mapped_column(DateTime(timezone=True), default=_now)


class Base(DeclarativeBase):
    """Declarative base with deterministic constraint names (stable migrations)."""

    metadata = MetaData(
        naming_convention={
            "ix": "ix_%(table_name)s_%(column_0_name)s",
            "uq": "uq_%(table_name)s_%(column_0_name)s",
            "ck": "ck_%(table_name)s_%(constraint_name)s",
            "fk": "fk_%(table_name)s_%(column_0_name)s_%(referred_table_name)s",
            "pk": "pk_%(table_name)s",
        }
    )


class Hospital(Base):
    """A tenant: one participating hospital (a partition of the public dataset)."""

    __tablename__ = "hospitals"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    slug: Mapped[str] = mapped_column(String(64), unique=True)  # = federation client id
    name: Mapped[str] = mapped_column(String(200))
    created_at: Mapped[datetime] = _created()
    #: Set when a hospital whose data was unlearned joins training again (see jobs/membership.py).
    rejoined_at: Mapped[datetime | None] = _ts(nullable=True)


class User(Base):
    """A person with exactly one role; hospital admins belong to one hospital."""

    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint(_in("role", ROLES), name="role"),
        CheckConstraint(
            "(role = 'hospital_admin' AND hospital_id IS NOT NULL) "
            "OR (role = 'platform_admin' AND hospital_id IS NULL) OR role = 'auditor'",
            name="role_tenant",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    email: Mapped[str] = mapped_column(String(320), unique=True)  # stored lower-case
    password_hash: Mapped[str] = mapped_column(String(255))
    role: Mapped[str] = mapped_column(String(32))
    hospital_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("hospitals.id"), index=True)
    is_active: Mapped[bool] = mapped_column(Boolean, default=True)
    mfa_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = _created()
    last_login_at: Mapped[datetime | None] = _ts(nullable=True)


class Invitation(Base):
    """A one-time, expiring invitation; only the token's SHA-256 is stored."""

    __tablename__ = "invitations"
    __table_args__ = (CheckConstraint(_in("role", ROLES), name="role"),)

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    email: Mapped[str] = mapped_column(String(320), index=True)
    role: Mapped[str] = mapped_column(String(32))
    hospital_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("hospitals.id"))
    created_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime] = _ts()
    used_at: Mapped[datetime | None] = _ts(nullable=True)
    used_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))


class RefreshToken(Base):
    """A rotating refresh token; reuse of a rotated token revokes its whole family."""

    __tablename__ = "refresh_tokens"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), index=True)
    family_id: Mapped[uuid.UUID] = mapped_column(Uuid, index=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    created_at: Mapped[datetime] = _created()
    expires_at: Mapped[datetime] = _ts()
    revoked_at: Mapped[datetime | None] = _ts(nullable=True)
    replaced_by: Mapped[uuid.UUID | None] = mapped_column(Uuid)


class MfaSecret(Base):
    """A user's TOTP secret, encrypted with the configured Fernet key."""

    __tablename__ = "mfa_secrets"

    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"), primary_key=True)
    secret_encrypted: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()
    confirmed_at: Mapped[datetime | None] = _ts(nullable=True)
    last_used_step: Mapped[int | None] = mapped_column(BigInteger)


class AccessRequest(Base):
    """A submission of the public landing-page form."""

    __tablename__ = "access_requests"

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    name: Mapped[str] = mapped_column(String(200))
    email: Mapped[str] = mapped_column(String(320))
    organization: Mapped[str] = mapped_column(String(200))
    message: Mapped[str] = mapped_column(Text)
    created_at: Mapped[datetime] = _created()


class Job(Base):
    """A background job; ``hospital_id`` NULL means platform-wide (training)."""

    __tablename__ = "jobs"
    __table_args__ = (
        CheckConstraint(_in("type", JOB_TYPES), name="type"),
        CheckConstraint(_in("status", JOB_STATUSES), name="status"),
        Index("ix_jobs_status_created_at", "status", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    type: Mapped[str] = mapped_column(String(32))
    status: Mapped[str] = mapped_column(String(16), default="queued")
    hospital_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("hospitals.id"), index=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    training_job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("jobs.id"))
    params: Mapped[dict[str, Any]] = mapped_column(_JSON)
    result: Mapped[dict[str, Any] | None] = mapped_column(_JSON)
    error: Mapped[str | None] = mapped_column(Text)
    run_id: Mapped[str | None] = mapped_column(String(200))
    created_at: Mapped[datetime] = _created()
    started_at: Mapped[datetime | None] = _ts(nullable=True)
    finished_at: Mapped[datetime | None] = _ts(nullable=True)


class JobEvent(Base):
    """One progress event; ``hospital_id`` set = visible only to that tenant (+ platform)."""

    __tablename__ = "job_events"
    __table_args__ = (UniqueConstraint("job_id", "seq", name="uq_job_events_job_id_seq"),)

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id"), index=True)
    seq: Mapped[int] = mapped_column(Integer)
    type: Mapped[str] = mapped_column(String(64))
    ts: Mapped[datetime] = _ts()
    hospital_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("hospitals.id"))
    payload: Mapped[dict[str, Any]] = mapped_column(_JSON)


class ModelVersionRow(Base):
    """A version of the global model; at most one is ``active`` platform-wide."""

    __tablename__ = "model_versions"
    __table_args__ = (
        CheckConstraint(_in("status", VERSION_STATUSES), name="status"),
        UniqueConstraint("training_job_id", "version", name="uq_model_versions_job_version"),
        Index(
            "uq_model_versions_one_active",
            "status",
            unique=True,
            postgresql_where=text("status = 'active'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    training_job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id"))
    version: Mapped[int] = mapped_column(Integer)
    strategy: Mapped[str] = mapped_column(String(32))
    parent_version: Mapped[int | None] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(16))
    state_sha256: Mapped[str] = mapped_column(String(64))
    checkpoint: Mapped[str] = mapped_column(String(500))
    test_accuracy: Mapped[float | None] = mapped_column(Float)
    created_by_job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id"))
    deletion_request_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("deletion_requests.id")
    )
    created_at: Mapped[datetime] = _created()


class ContributionRow(Base):
    """Metadata of one stored weighted update delta_{c,t}; the tensor stays on disk."""

    __tablename__ = "contribution_records"
    __table_args__ = (
        UniqueConstraint(
            "training_job_id", "client_id", "round_index", name="uq_contribution_records_key"
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    training_job_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("jobs.id"), index=True)
    hospital_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("hospitals.id"), index=True)
    run_id: Mapped[str] = mapped_column(String(200))
    client_id: Mapped[str] = mapped_column(String(64))
    round_index: Mapped[int] = mapped_column(Integer)
    num_samples: Mapped[int] = mapped_column(Integer)
    weight: Mapped[float] = mapped_column(Float)
    update_l2_norm: Mapped[float] = mapped_column(Float)
    weighted_delta_l2_norm: Mapped[float] = mapped_column(Float)
    cosine_to_aggregate: Mapped[float | None] = mapped_column(Float)
    layer_l2_norms: Mapped[dict[str, Any]] = mapped_column(_JSON)
    checkpoint_before: Mapped[dict[str, Any] | None] = mapped_column(_JSON)
    checkpoint_after: Mapped[dict[str, Any] | None] = mapped_column(_JSON)
    delta_path: Mapped[str | None] = mapped_column(String(500))
    delta_sha256: Mapped[str | None] = mapped_column(String(64))
    delta_size_bytes: Mapped[int | None] = mapped_column(BigInteger)
    recorded_at: Mapped[datetime] = _ts()
    deleted_at: Mapped[datetime | None] = _ts(nullable=True)
    deletion_request_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("deletion_requests.id")
    )


class DeletionRequest(Base):
    """A hospital's request to remove its data's influence (four-eyes approved)."""

    __tablename__ = "deletion_requests"
    __table_args__ = (
        CheckConstraint(_in("status", DELETION_STATUSES), name="status"),
        Index(
            "uq_deletion_requests_one_active",
            "hospital_id",
            unique=True,
            postgresql_where=text(_in("status", ACTIVE_DELETION_STATUSES)),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(Uuid, primary_key=True, default=uuid.uuid4)
    hospital_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("hospitals.id"), index=True)
    requested_by: Mapped[uuid.UUID] = mapped_column(ForeignKey("users.id"))
    status: Mapped[str] = mapped_column(String(16), default="draft")
    reason: Mapped[str] = mapped_column(Text)
    training_job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("jobs.id"))
    unlearn_job_id: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("jobs.id"))
    decided_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id"))
    decision_note: Mapped[str | None] = mapped_column(Text)
    result: Mapped[dict[str, Any] | None] = mapped_column(_JSON)
    created_at: Mapped[datetime] = _created()
    submitted_at: Mapped[datetime | None] = _ts(nullable=True)
    decided_at: Mapped[datetime | None] = _ts(nullable=True)
    completed_at: Mapped[datetime | None] = _ts(nullable=True)


class AuditLog(Base):
    """Append-only, SHA-256 hash-chained audit trail (UPDATE/DELETE blocked by trigger)."""

    __tablename__ = "audit_log"

    id: Mapped[int] = mapped_column(BigInteger, Identity(), primary_key=True)
    ts: Mapped[datetime] = _ts()
    actor_id: Mapped[uuid.UUID | None] = mapped_column(Uuid)
    actor_role: Mapped[str | None] = mapped_column(String(32))
    tenant_id: Mapped[uuid.UUID | None] = mapped_column(Uuid, index=True)
    action: Mapped[str] = mapped_column(String(64))
    target_type: Mapped[str | None] = mapped_column(String(64))
    target_id: Mapped[str | None] = mapped_column(String(100))
    payload: Mapped[dict[str, Any]] = mapped_column(_JSON)
    payload_hash: Mapped[str] = mapped_column(String(64))
    prev_hash: Mapped[str] = mapped_column(String(64))
    hash: Mapped[str] = mapped_column(String(64), unique=True)
