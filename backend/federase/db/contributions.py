"""Contribution records in PostgreSQL; the delta tensors stay on disk as hashed files.

:class:`DbContributionRepository` implements the ML ``ContributionRepository``
protocol for a platform training job. :func:`erase_deltas` removes one hospital's
stored deltas after a verified unlearning: each file is overwritten with random
bytes, flushed to disk and unlinked, and its row is marked deleted. On SSDs and
copy-on-write or journaling file systems an overwrite does not guarantee that
the old blocks are physically gone; the record says exactly what was done.
"""

import os
import secrets
import uuid
from collections.abc import Callable, Mapping
from dataclasses import replace
from datetime import datetime
from pathlib import Path
from typing import Any, Final

import torch
from sqlalchemy import select
from torch import Tensor

from federase.core.security import utc_now
from federase.db.models import ContributionRow
from federase.db.session import SessionFactory, transaction
from federase.ml.contribution.tracker import ArtifactRef, ContributionRecord
from federase.ml.training.checkpoint import load_checkpoint, save_checkpoint

__all__ = ["ERASURE_METHOD", "DbContributionRepository", "erase_deltas"]

ERASURE_METHOD: Final = (
    "overwritten once with random bytes, fsynced and unlinked; physical erasure is "
    "not guaranteed on SSDs or copy-on-write/journaling file systems"
)
StateDict = dict[str, Tensor]


def _ref(data: Mapping[str, Any] | None) -> ArtifactRef | None:
    return None if data is None else ArtifactRef(**data)


def _dump(ref: ArtifactRef | None) -> dict[str, Any] | None:
    return (
        None
        if ref is None
        else {"path": ref.path, "sha256": ref.sha256, "size_bytes": ref.size_bytes}
    )


class DbContributionRepository:
    """Records of one training job in the ``contribution_records`` table."""

    def __init__(
        self,
        factory: SessionFactory,
        *,
        training_job_id: uuid.UUID,
        hospital_ids: Mapping[str, uuid.UUID],
        root: Path,
    ) -> None:
        """Store deltas under ``root``; ``hospital_ids`` maps client id -> hospital id."""
        self._factory = factory
        self.training_job_id = training_job_id
        self._hospitals = dict(hospital_ids)
        self.root = root

    def add(self, record: ContributionRecord, delta: Mapping[str, Tensor]) -> ContributionRecord:
        """Write the delta (float32, hashed) to disk, then its metadata row."""
        info = save_checkpoint(
            self.root / f"round_{record.round_index:03d}",
            record.client_id,
            {key: value.to(torch.float32) for key, value in delta.items()},
            record.to_dict(),
        )
        size = info.weights_path.stat().st_size + info.metadata_path.stat().st_size
        ref = ArtifactRef(
            info.weights_path.relative_to(self.root).as_posix(), info.weights_sha256, size
        )
        stored = replace(record, delta=ref)
        with transaction(self._factory) as session:
            session.add(
                ContributionRow(
                    training_job_id=self.training_job_id,
                    hospital_id=self._hospitals[record.client_id],
                    run_id=record.run_id,
                    client_id=record.client_id,
                    round_index=record.round_index,
                    num_samples=record.num_samples,
                    weight=record.weight,
                    update_l2_norm=record.update_l2_norm,
                    weighted_delta_l2_norm=record.weighted_delta_l2_norm,
                    cosine_to_aggregate=record.cosine_to_aggregate,
                    layer_l2_norms=dict(record.layer_l2_norms),
                    checkpoint_before=_dump(record.checkpoint_before),
                    checkpoint_after=_dump(record.checkpoint_after),
                    delta_path=ref.path,
                    delta_sha256=ref.sha256,
                    delta_size_bytes=ref.size_bytes,
                    recorded_at=datetime.fromisoformat(record.recorded_at),
                )
            )
        return stored

    def records(self, client_id: str | None = None) -> list[ContributionRecord]:
        """Records that still have their delta, ordered by round then client."""
        query = select(ContributionRow).where(
            ContributionRow.training_job_id == self.training_job_id,
            ContributionRow.deleted_at.is_(None),
        )
        if client_id is not None:
            query = query.where(ContributionRow.client_id == client_id)
        with self._factory() as session:
            rows = session.scalars(
                query.order_by(ContributionRow.round_index, ContributionRow.client_id)
            ).all()
        return [
            ContributionRecord(
                run_id=row.run_id,
                client_id=row.client_id,
                round_index=row.round_index,
                num_samples=row.num_samples,
                weight=row.weight,
                update_l2_norm=row.update_l2_norm,
                weighted_delta_l2_norm=row.weighted_delta_l2_norm,
                layer_l2_norms={k: float(v) for k, v in row.layer_l2_norms.items()},
                cosine_to_aggregate=row.cosine_to_aggregate,
                checkpoint_before=_ref(row.checkpoint_before),
                checkpoint_after=_ref(row.checkpoint_after),
                recorded_at=row.recorded_at.isoformat(),
                delta=None
                if row.delta_path is None or row.delta_sha256 is None
                else ArtifactRef(row.delta_path, row.delta_sha256, row.delta_size_bytes or 0),
            )
            for row in rows
        ]

    def load_delta(self, record: ContributionRecord) -> StateDict:
        """Load and verify (file and content SHA-256) the delta of ``record``."""
        if record.delta is None:
            raise ValueError("record has no stored delta")
        loaded = load_checkpoint((self.root / record.delta.path).with_suffix(".json"))
        if loaded.weights_sha256 != record.delta.sha256:
            raise ValueError(f"delta {record.delta.path} does not match its record")
        return loaded.state_dict


def _overwrite_and_unlink(path: Path) -> int:
    size = path.stat().st_size
    with path.open("r+b") as handle:
        remaining = size
        while remaining:
            chunk = min(remaining, 1 << 20)
            handle.write(secrets.token_bytes(chunk))
            remaining -= chunk
        handle.flush()
        os.fsync(handle.fileno())
    path.unlink()
    return size


def erase_deltas(
    factory: SessionFactory,
    *,
    hospital_id: uuid.UUID,
    deletion_request_id: uuid.UUID,
    root_of: Callable[[str], Path],
) -> dict[str, Any]:
    """Overwrite and unlink every stored delta of one hospital, in every training job.

    ``root_of`` maps a row's ``run_id`` to its contributions directory. Rows stay
    (metadata: round, weight, norms) so the history remains auditable; only the
    tensors are destroyed. Files already gone are counted, not an error.
    """
    files = missing = overwritten = 0
    with transaction(factory) as session:
        rows = session.scalars(
            select(ContributionRow)
            .where(
                ContributionRow.hospital_id == hospital_id,
                ContributionRow.deleted_at.is_(None),
            )
            .with_for_update()
        ).all()
        now = utc_now()
        for row in rows:
            if row.delta_path is not None:
                weights = root_of(row.run_id) / row.delta_path
                for path in (weights, weights.with_suffix(".json")):
                    if path.is_file():
                        overwritten += _overwrite_and_unlink(path)
                        files += 1
                    else:
                        missing += 1
            row.deleted_at = now
            row.deletion_request_id = deletion_request_id
    return {
        "records": len(rows),
        "training_runs": sorted({row.run_id for row in rows}),
        "files_erased": files,
        "files_already_missing": missing,
        "bytes_overwritten": overwritten,
        "method": ERASURE_METHOD,
    }
