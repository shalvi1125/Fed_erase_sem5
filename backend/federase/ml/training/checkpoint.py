"""Checkpoints: weights file + metadata JSON, covered by SHA-256 and verified on load.

Layout for a checkpoint named ``round_003`` in ``dir``::

    dir/round_003.pt     torch.save(state_dict)
    dir/round_003.json   {"format_version", "weights_file", "weights_sha256",
                          "state_sha256", "metadata", "metadata_sha256"}

``weights_sha256`` hashes the file; ``state_sha256`` hashes the tensors themselves
(:func:`state_dict_sha256`: names, dtypes, shapes and raw bytes), so two
checkpoints with identical weights have the same ``state_sha256`` even if
``torch.save`` serialised them differently. The file is hashed *before* it is
unpickled (and loaded with ``weights_only=True``), so a modified file is
rejected without being parsed. This detects corruption and naive tampering; it
is not a signature, since anyone who can rewrite both files can recompute them.
"""

import hashlib
import json
import os
import tempfile
from collections.abc import Mapping
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Final

import torch
from torch import Tensor

from federase.ml.datasets.medmnist_loader import sha256_file

__all__ = [
    "FORMAT_VERSION",
    "CheckpointError",
    "CheckpointInfo",
    "LoadedCheckpoint",
    "load_checkpoint",
    "read_checkpoint_record",
    "save_checkpoint",
    "state_dict_sha256",
]

FORMAT_VERSION: Final = 2
_READABLE_VERSIONS: Final = frozenset({1, 2})  # v1 (Phase 1) has no state_sha256


class CheckpointError(ValueError):
    """A checkpoint is missing, malformed or fails its integrity check."""


@dataclass(frozen=True)
class CheckpointInfo:
    """Where a checkpoint was written, its hashes and its size on disk."""

    weights_path: Path
    metadata_path: Path
    weights_sha256: str
    state_sha256: str
    size_bytes: int


@dataclass(frozen=True)
class LoadedCheckpoint:
    """Verified weights and metadata."""

    state_dict: dict[str, Tensor]
    metadata: dict[str, Any]
    weights_sha256: str
    state_sha256: str


def state_dict_sha256(state_dict: Mapping[str, Tensor]) -> str:
    """Content hash of a state dict: sorted names, dtypes, shapes and tensor bytes."""
    digest = hashlib.sha256()
    for key in sorted(state_dict):
        tensor = state_dict[key].detach().cpu().contiguous()
        digest.update(f"{key}|{tensor.dtype}|{tuple(tensor.shape)}|".encode())
        digest.update(tensor.reshape(-1).view(torch.uint8).numpy().tobytes())
    return digest.hexdigest()


def _canonical_sha256(value: Any) -> str:
    text = json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return hashlib.sha256(text.encode()).hexdigest()


def _atomic_write(path: Path, write: Any) -> None:
    descriptor, temporary = tempfile.mkstemp(dir=path.parent, prefix=f".{path.name}.")
    os.close(descriptor)
    try:
        write(Path(temporary))
        os.replace(temporary, path)
    except BaseException:
        Path(temporary).unlink(missing_ok=True)
        raise


def save_checkpoint(
    directory: Path, name: str, state_dict: Mapping[str, Tensor], metadata: Mapping[str, Any]
) -> CheckpointInfo:
    """Write weights and metadata atomically and return their location and hashes.

    Args:
        directory: Target directory (created if needed).
        name: File stem, e.g. ``"round_003"``; must not contain path separators.
        state_dict: Model weights; saved as CPU tensors.
        metadata: JSON-serialisable description (run id, round, metrics, ...).
    """
    if Path(name).name != name or not name:
        raise ValueError(f"invalid checkpoint name: {name!r}")
    directory.mkdir(parents=True, exist_ok=True)
    weights_path = directory / f"{name}.pt"
    metadata_path = directory / f"{name}.json"
    cpu_state = {key: value.detach().cpu() for key, value in state_dict.items()}
    _atomic_write(weights_path, lambda tmp: torch.save(cpu_state, tmp))
    weights_sha256 = sha256_file(weights_path)
    state_sha256 = state_dict_sha256(cpu_state)
    meta = dict(metadata)
    record = {
        "format_version": FORMAT_VERSION,
        "weights_file": weights_path.name,
        "weights_sha256": weights_sha256,
        "state_sha256": state_sha256,
        "metadata": meta,
        "metadata_sha256": _canonical_sha256(meta),
    }
    _atomic_write(
        metadata_path,
        lambda tmp: tmp.write_text(
            json.dumps(record, indent=2) + "\n", encoding="utf-8", newline="\n"
        ),
    )
    size = weights_path.stat().st_size + metadata_path.stat().st_size
    return CheckpointInfo(weights_path, metadata_path, weights_sha256, state_sha256, size)


def read_checkpoint_record(metadata_path: Path) -> dict[str, Any]:
    """Read a checkpoint's metadata JSON, verifying its metadata hash (weights not read).

    Raises:
        CheckpointError: If the file is unreadable, malformed or its metadata hash differs.
    """
    try:
        record = json.loads(metadata_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise CheckpointError(f"cannot read checkpoint metadata {metadata_path}: {exc}") from exc
    if not isinstance(record, dict) or record.get("format_version") not in _READABLE_VERSIONS:
        raise CheckpointError(f"{metadata_path}: unsupported checkpoint format")
    weights_file = record.get("weights_file")
    if not isinstance(weights_file, str) or Path(weights_file).name != weights_file:
        raise CheckpointError(f"{metadata_path}: invalid weights_file")
    metadata = record.get("metadata")
    if not isinstance(metadata, dict) or record.get("metadata_sha256") != _canonical_sha256(
        metadata
    ):
        raise CheckpointError(f"{metadata_path}: metadata SHA-256 mismatch; refusing to load")
    return record


def load_checkpoint(
    metadata_path: Path, *, map_location: str | torch.device = "cpu"
) -> LoadedCheckpoint:
    """Verify and load a checkpoint from its metadata JSON.

    Raises:
        CheckpointError: If a file is missing or malformed, or any hash does not match.
    """
    record = read_checkpoint_record(metadata_path)
    weights_path = metadata_path.with_name(record["weights_file"])
    if not weights_path.is_file():
        raise CheckpointError(f"missing weights file {weights_path}")
    actual = sha256_file(weights_path)
    if actual != record.get("weights_sha256"):
        raise CheckpointError(f"{weights_path}: weights SHA-256 mismatch; refusing to load")
    state_dict = torch.load(weights_path, map_location=map_location, weights_only=True)
    state_sha256 = state_dict_sha256(state_dict)
    expected_state = record.get("state_sha256")
    if expected_state is not None and expected_state != state_sha256:
        raise CheckpointError(f"{weights_path}: state SHA-256 mismatch; refusing to load")
    return LoadedCheckpoint(state_dict, record["metadata"], actual, state_sha256)
