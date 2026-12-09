"""Contribution tracking: what each hospital added to the global model, round by round.

FedAvg round t over participants P_t with weights a_{c,t} = n_c / sum_{k in P_t} n_k:

    w_t = sum_c a_{c,t} w_{c,t} = w_{t-1} + sum_c delta_{c,t},
    delta_{c,t} = a_{c,t} (w_{c,t} - w_{t-1}),

so w_T = w_0 + sum_t sum_c delta_{c,t} (see docs/influence.md). The tracker
stores every delta_{c,t} as a float32 tensor file with SHA-256 plus metadata,
through a :class:`ContributionRepository` (files now; a database later).
"""

import math
from collections.abc import Mapping, Sequence
from dataclasses import asdict, dataclass, replace
from pathlib import Path
from typing import Any, Protocol

import torch
from torch import Tensor

from federase.core.provenance import utc_now
from federase.ml.federated.fedavg import ClientUpdate, RoundSummary, StateDict
from federase.ml.training.checkpoint import (
    CheckpointInfo,
    load_checkpoint,
    read_checkpoint_record,
    save_checkpoint,
)

__all__ = [
    "ArtifactRef",
    "ContributionRecord",
    "ContributionRepository",
    "ContributionTracker",
    "FileContributionRepository",
    "reconstruct",
]


@dataclass(frozen=True)
class ArtifactRef:
    """A stored file: path (relative to its store or project root), SHA-256 and size."""

    path: str
    sha256: str
    size_bytes: int


@dataclass(frozen=True)
class ContributionRecord:
    """Metadata of one stored delta_{c,t}.

    ``update_l2_norm`` and ``layer_l2_norms`` describe the raw update
    ``w_{c,t} - w_{t-1}``; ``weighted_delta_l2_norm`` is the norm of the stored
    ``a_{c,t}`` times it; ``cosine_to_aggregate`` compares the raw update with the
    round's aggregated update ``w_t - w_{t-1}`` (None if either is zero).
    """

    run_id: str
    client_id: str
    round_index: int
    num_samples: int
    weight: float
    update_l2_norm: float
    weighted_delta_l2_norm: float
    layer_l2_norms: dict[str, float]
    cosine_to_aggregate: float | None
    checkpoint_before: ArtifactRef | None
    checkpoint_after: ArtifactRef | None
    recorded_at: str
    delta: ArtifactRef | None = None  # set by the repository once stored

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return asdict(self)

    @classmethod
    def from_dict(cls, data: Mapping[str, Any]) -> "ContributionRecord":
        """Inverse of :meth:`to_dict`."""
        refs = {
            key: None if data.get(key) is None else ArtifactRef(**data[key])
            for key in ("checkpoint_before", "checkpoint_after", "delta")
        }
        return cls(**{**data, **refs})


class ContributionRepository(Protocol):
    """Storage for contribution records and their delta tensors (files under ``root``)."""

    root: Path

    def add(self, record: ContributionRecord, delta: Mapping[str, Tensor]) -> ContributionRecord:
        """Store ``delta`` and its record; return the record with ``delta`` set."""

    def records(self, client_id: str | None = None) -> list[ContributionRecord]:
        """All records (optionally of one client), ordered by round then client."""

    def load_delta(self, record: ContributionRecord) -> StateDict:
        """Load a stored delta, verifying its SHA-256."""


class FileContributionRepository:
    """Deltas as checkpoint-format files: ``<root>/round_NNN/<client>.pt`` + ``.json``."""

    def __init__(self, root: Path) -> None:
        """Use (and create on first write) ``root``."""
        self.root = root

    def add(self, record: ContributionRecord, delta: Mapping[str, Tensor]) -> ContributionRecord:
        """Store ``delta`` (float32) with ``record`` as its checkpoint metadata."""
        info = save_checkpoint(
            self.root / f"round_{record.round_index:03d}",
            record.client_id,
            {key: value.to(torch.float32) for key, value in delta.items()},
            record.to_dict(),
        )
        return replace(record, delta=self._ref(info.weights_path, info.weights_sha256))

    def _ref(self, weights_path: Path, sha256: str) -> ArtifactRef:
        size = weights_path.stat().st_size + weights_path.with_suffix(".json").stat().st_size
        return ArtifactRef(weights_path.relative_to(self.root).as_posix(), sha256, size)

    def records(self, client_id: str | None = None) -> list[ContributionRecord]:
        """Read every record's metadata (hash-checked), without loading tensors."""
        found = []
        for path in self.root.glob("round_*/*.json"):
            stored = read_checkpoint_record(path)
            record = ContributionRecord.from_dict(stored["metadata"])
            if client_id is None or record.client_id == client_id:
                weights = path.with_name(stored["weights_file"])
                found.append(replace(record, delta=self._ref(weights, stored["weights_sha256"])))
        return sorted(found, key=lambda r: (r.round_index, r.client_id))

    def load_delta(self, record: ContributionRecord) -> StateDict:
        """Load and verify (file and content SHA-256) the delta of ``record``."""
        if record.delta is None:
            raise ValueError("record has no stored delta")
        loaded = load_checkpoint((self.root / record.delta.path).with_suffix(".json"))
        if loaded.weights_sha256 != record.delta.sha256:
            raise ValueError(f"delta {record.delta.path} does not match its record")
        return loaded.state_dict


def _cosine(a: Mapping[str, Tensor], b: Mapping[str, Tensor]) -> float | None:
    dot = sum(float((a[k].double() * b[k].double()).sum()) for k in a)
    norm_a = math.sqrt(sum(float(a[k].double().square().sum()) for k in a))
    norm_b = math.sqrt(sum(float(b[k].double().square().sum()) for k in a))
    return None if norm_a == 0 or norm_b == 0 else dot / (norm_a * norm_b)


def _ref(info: CheckpointInfo | None, relative_to: Path | None) -> ArtifactRef | None:
    if info is None:
        return None
    path = info.weights_path
    if relative_to is not None and path.is_relative_to(relative_to):
        path = path.relative_to(relative_to)
    return ArtifactRef(path.as_posix(), info.weights_sha256, info.size_bytes)


class ContributionTracker:
    """Implements the FedAvg :class:`~federase.ml.federated.fedavg.UpdateTracker` hook.

    Buffers each round's client updates; at round end computes
    ``delta_{c,t} = a_{c,t} (w_{c,t} - w_{t-1})`` with the exact aggregation weights
    and stores it with its metadata in ``repository``.
    """

    def __init__(
        self, repository: ContributionRepository, *, run_id: str, relative_to: Path | None = None
    ) -> None:
        """Track into ``repository``; checkpoint paths are stored relative to ``relative_to``."""
        self.repository = repository
        self.run_id = run_id
        self.relative_to = relative_to
        self._pending: list[ClientUpdate] = []
        self.stored: list[ContributionRecord] = []

    def on_client_update(self, update: ClientUpdate) -> None:
        """Buffer a client update until its round is aggregated."""
        self._pending.append(update)

    def on_round_end(self, summary: RoundSummary) -> None:
        """Compute and store every participant's weighted delta for this round."""
        pending, self._pending = self._pending, []
        if sorted(u.client_id for u in pending) != sorted(summary.weights) or any(
            u.round_index != summary.round_index for u in pending
        ):
            raise ValueError(f"round {summary.round_index}: updates do not match the aggregation")
        aggregate = {
            key: summary.global_after[key].double() - summary.global_before[key].double()
            for key in pending[0].delta
        }
        for update in pending:
            weight = summary.weights[update.client_id]
            delta = {key: (value.double() * weight).float() for key, value in update.delta.items()}
            layer_norms = {key: float(value.double().norm()) for key, value in update.delta.items()}
            record = ContributionRecord(
                run_id=self.run_id,
                client_id=update.client_id,
                round_index=summary.round_index,
                num_samples=update.num_samples,
                weight=weight,
                update_l2_norm=update.update_l2_norm,
                weighted_delta_l2_norm=math.sqrt(
                    sum(float(v.double().square().sum()) for v in delta.values())
                ),
                layer_l2_norms=layer_norms,
                cosine_to_aggregate=_cosine(update.delta, aggregate),
                checkpoint_before=_ref(summary.checkpoint_before, self.relative_to),
                checkpoint_after=_ref(summary.checkpoint_after, self.relative_to),
                recorded_at=utc_now().isoformat(),
            )
            self.stored.append(self.repository.add(record, delta))


def reconstruct(
    initial: Mapping[str, Tensor],
    repository: ContributionRepository,
    records: Sequence[ContributionRecord],
) -> StateDict:
    """``w_0 + sum`` of the given records' deltas (accumulated in float64)."""
    total = {key: value.double().clone() for key, value in initial.items()}
    for record in records:
        for key, value in repository.load_delta(record).items():
            total[key] += value.double()
    return {key: total[key].to(initial[key].dtype) for key in initial}
