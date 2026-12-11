"""The Unlearning Theater snapshot: the database records the animation is computed from.

The Theater is a pure function of this snapshot and the job's event stream. The
snapshot carries no tensors and nothing another tenant could not already infer:
for a hospital user, the other participants are pseudonymous and only their
aggregate influence share is included.
"""

import uuid
from datetime import datetime

from pydantic import BaseModel, Field

from federase.api.schemas.platform import JobOut, ModelVersionOut

__all__ = [
    "INFLUENCE_MEASURE",
    "TheaterActor",
    "TheaterAuditEntry",
    "TheaterOut",
    "TheaterParticipant",
    "TheaterRound",
    "TheaterTraining",
    "TheaterWorkflow",
]

INFLUENCE_MEASURE = (
    "Share of the summed L2 norms of each hospital's recorded weighted updates "
    "(w_c,t * delta_c,t) over all training rounds of the model being unlearned."
)


class TheaterActor(BaseModel):
    """A user who acted on the request."""

    email: str
    role: str


class TheaterWorkflow(BaseModel):
    """The deletion request behind the job, with step-up evidence from the audit log."""

    request_id: uuid.UUID
    status: str
    reason: str
    created_at: datetime
    submitted_at: datetime | None
    decided_at: datetime | None
    completed_at: datetime | None
    decision_note: str | None
    requested_by: TheaterActor | None
    decided_by: TheaterActor | None
    submit_step_up_at: datetime | None = Field(
        description="Step-up granted to the submitter within its lifetime before submission."
    )
    decide_step_up_at: datetime | None = Field(
        description="Step-up granted to the approver within its lifetime before the decision."
    )
    latest_job_id: uuid.UUID | None = Field(
        default=None,
        description="The request's most recent unlearning job (differs after a retry).",
    )
    can_retry: bool = Field(
        default=False,
        description="The run stopped with an error or was interrupted; a platform admin may "
        "run it again (POST /deletion-requests/{id}/retry).",
    )


class TheaterParticipant(BaseModel):
    """One hospital of the trained federation and its measured influence share."""

    key: str = Field(description="Stable key (slug, or other-N when pseudonymous).")
    label: str
    is_target: bool
    is_viewer: bool = Field(description="The caller's own hospital.")
    pseudonymous: bool
    influence_share: float = Field(ge=0, le=1)
    weighted_norm_sum: float
    updates: int = Field(description="Recorded weighted updates (one per round taken part).")
    first_round: int | None


class TheaterRound(BaseModel):
    """One recorded update of the target hospital (metadata only)."""

    round: int
    weighted_delta_l2_norm: float
    num_samples: int
    delta_size_bytes: int | None
    erased_at: datetime | None


class TheaterAuditEntry(BaseModel):
    """An audit entry about the job, its request, its versions or the step-ups."""

    id: int
    ts: datetime
    action: str
    target_type: str | None
    target_id: str | None
    event_seq: int | None = Field(description="For audited job events: the event's seq.")
    event_payload_matches: bool | None = Field(
        description="For audited job events: the stored event still hashes to the audited SHA-256."
    )


class TheaterTraining(BaseModel):
    """The training job whose model is being unlearned."""

    job_id: uuid.UUID
    run_id: str | None
    rounds: int | None
    test_accuracy: float | None
    finished_at: datetime | None


class TheaterOut(BaseModel):
    """Everything the Theater shows that does not come from the event stream."""

    job: JobOut
    training: TheaterTraining | None
    workflow: TheaterWorkflow | None
    influence_measure: str
    participants: list[TheaterParticipant]
    target_rounds: list[TheaterRound]
    versions: list[ModelVersionOut]
    audit: list[TheaterAuditEntry]
    report_available: bool
