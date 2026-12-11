"""Bodies of the admin, public, hospital, model, job, deletion and audit endpoints."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import BaseModel, ConfigDict, Field, StringConstraints

from federase.api.schemas.common import StrictBody

__all__ = [
    "AccessRequestIn",
    "AccessRequestOut",
    "AuditEntryOut",
    "AuditVerifyOut",
    "ContributionOut",
    "DeletionCreate",
    "DeletionDecision",
    "DeletionOut",
    "HospitalOut",
    "InvitationCreate",
    "InvitationCreated",
    "InvitationOut",
    "JobEventOut",
    "JobOut",
    "ModelVersionOut",
    "TrainingJobCreate",
]

Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
LongText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
Email = Annotated[str, StringConstraints(strip_whitespace=True, min_length=3, max_length=320)]
Role = Literal["platform_admin", "hospital_admin", "auditor"]


class Row(BaseModel):
    """Response model read from ORM rows."""

    model_config = ConfigDict(from_attributes=True)


# ---------------------------------------------------------------- public/admin


class AccessRequestIn(StrictBody):
    """Landing-page form: who wants access and why."""

    name: Text
    email: Email
    organization: Text
    message: LongText


class AccessRequestOut(Row):
    """A stored access request (platform admins only)."""

    id: uuid.UUID
    name: str
    email: str
    organization: str
    message: str
    created_at: datetime


class InvitationCreate(StrictBody):
    """Who to invite, with which role (and hospital for hospital-scoped roles)."""

    email: Email
    role: Role
    hospital_id: uuid.UUID | None = None


class InvitationOut(Row):
    """An invitation without its token."""

    id: uuid.UUID
    email: str
    role: str
    hospital_id: uuid.UUID | None
    created_at: datetime
    expires_at: datetime
    used_at: datetime | None


class InvitationCreated(InvitationOut):
    """A new invitation. ``invite_url`` is shown once and never stored."""

    invite_url: str


# -------------------------------------------------------------------- tenants


class HospitalOut(Row):
    """A participating hospital (a partition of the public MedMNIST dataset)."""

    id: uuid.UUID
    slug: str
    name: str
    created_at: datetime
    rejoined_at: datetime | None = None
    withdrawn: bool = Field(
        default=False,
        description="Its data was unlearned: new training runs leave it out until it rejoins.",
    )


class ContributionOut(Row):
    """Metadata of one stored weighted update (no tensors)."""

    training_job_id: uuid.UUID
    client_id: str
    round_index: int
    num_samples: int
    weight: float
    update_l2_norm: float
    weighted_delta_l2_norm: float
    cosine_to_aggregate: float | None
    delta_sha256: str | None
    delta_size_bytes: int | None
    recorded_at: datetime
    deleted_at: datetime | None
    deletion_request_id: uuid.UUID | None


# ---------------------------------------------------------------------- models


class ModelVersionOut(Row):
    """A global model version. ``status``: active, superseded or rejected."""

    id: uuid.UUID
    training_job_id: uuid.UUID
    version: int
    strategy: str
    parent_version: int | None
    status: str
    state_sha256: str
    test_accuracy: float | None
    created_by_job_id: uuid.UUID | None = Field(
        description="Job that created it; hidden if that is another hospital's unlearn job."
    )
    created_at: datetime


# ------------------------------------------------------------------------ jobs


class TrainingJobCreate(StrictBody):
    """A ``fedavg`` experiment config with an unlearning section, under experiments/configs."""

    config: Annotated[str, StringConstraints(pattern=r"^[A-Za-z0-9_./-]{1,200}\.ya?ml$")]


class TrainingConfigOut(BaseModel):
    """A config a training job can run; ``config`` is what ``POST /jobs/training`` takes."""

    config: str
    name: str
    description: str
    dataset: str
    hospitals: int
    rounds: int
    seed: int


class DatasetClassOut(BaseModel):
    """One label of the dataset: training-split size and example images (PNG data URLs)."""

    index: int
    name: str
    train_count: int
    examples: list[str]


class DatasetPreviewOut(BaseModel):
    """What the training data looks like. Examples come from the public official test split."""

    name: str
    title: str
    description: str
    license: str
    task: str
    channels: int
    image_size: int
    split_sizes: dict[str, int]
    classes: list[DatasetClassOut]
    examples_from: Literal["official test split"] = "official test split"


class JobOut(Row):
    """A background job and its outcome."""

    id: uuid.UUID
    type: str
    status: str
    hospital_id: uuid.UUID | None
    training_job_id: uuid.UUID | None
    params: dict[str, Any]
    result: dict[str, Any] | None
    error: str | None
    run_id: str | None
    created_at: datetime
    started_at: datetime | None
    finished_at: datetime | None


class JobEventOut(BaseModel):
    """Event envelope (also the SSE ``data``); ``id`` is the per-job sequence number."""

    id: int
    job_id: uuid.UUID
    type: str
    ts: datetime
    payload: dict[str, Any]


# ------------------------------------------------------------------- deletions


class DeletionCreate(StrictBody):
    """Why the hospital asks for its data's influence to be removed."""

    reason: LongText


class DeletionDecision(StrictBody):
    """A platform admin's note on approval or rejection."""

    note: Annotated[str, StringConstraints(strip_whitespace=True, max_length=4000)] = ""


class DeletionOut(Row):
    """A deletion request and, once finished, its measured outcome."""

    id: uuid.UUID
    hospital_id: uuid.UUID
    requested_by: uuid.UUID
    status: str
    reason: str
    training_job_id: uuid.UUID | None
    unlearn_job_id: uuid.UUID | None
    decided_by: uuid.UUID | None
    decision_note: str | None
    result: dict[str, Any] | None
    created_at: datetime
    submitted_at: datetime | None
    decided_at: datetime | None
    completed_at: datetime | None


# ----------------------------------------------------------------------- audit


class AuditEntryOut(Row):
    """One audit-chain entry."""

    id: int
    ts: datetime
    actor_id: uuid.UUID | None
    actor_role: str | None
    tenant_id: uuid.UUID | None
    action: str
    target_type: str | None
    target_id: str | None
    payload: dict[str, Any]
    payload_hash: str
    prev_hash: str
    hash: str


class AuditVerifyOut(BaseModel):
    """Result of recomputing the whole chain."""

    ok: bool
    checked: int
    head_hash: str = Field(description="Hash of the last verified entry.")
    first_broken: dict[str, Any] | None
