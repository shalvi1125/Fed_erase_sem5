"""Seeded IID partitioning of training samples into simulated hospitals.

The hospitals are partitions of a public dataset, not real institutions. Index
lists are not written out; the metadata stores counts, class histograms and a
SHA-256 of each client's sorted index array, which is enough to verify that a
re-run produced the identical split.
"""

import hashlib
import json
import string
from pathlib import Path
from typing import Any

import numpy as np

__all__ = [
    "client_ids",
    "iid_partition",
    "indices_sha256",
    "partition_metadata",
    "save_partition_metadata",
]


def client_ids(num_clients: int) -> tuple[str, ...]:
    """Return ``hospital_a``, ``hospital_b``, ... for ``num_clients`` (at most 26)."""
    if not 1 <= num_clients <= len(string.ascii_lowercase):
        raise ValueError(f"num_clients must be in [1, 26], got {num_clients}")
    return tuple(f"hospital_{letter}" for letter in string.ascii_lowercase[:num_clients])


def iid_partition(indices: np.ndarray, num_clients: int, seed: int) -> dict[str, np.ndarray]:
    """Shuffle ``indices`` with a seeded PCG64 and cut them into near-equal shards.

    Shard sizes differ by at most one; each shard is returned sorted, as int64.
    The shards are disjoint and together contain every input index exactly once.
    """
    indices = np.asarray(indices, dtype=np.int64)
    if indices.ndim != 1 or np.unique(indices).size != indices.size:
        raise ValueError("indices must be a 1-D array without duplicates")
    if indices.size < num_clients:
        raise ValueError("need at least one sample per client")
    shuffled = np.random.Generator(np.random.PCG64(seed)).permutation(indices)
    return {
        client: np.sort(shard)
        for client, shard in zip(
            client_ids(num_clients), np.array_split(shuffled, num_clients), strict=True
        )
    }


def indices_sha256(indices: np.ndarray) -> str:
    """SHA-256 of the indices as little-endian int64 (platform independent)."""
    return hashlib.sha256(np.ascontiguousarray(indices, dtype="<i8").tobytes()).hexdigest()


def partition_metadata(
    partitions: dict[str, np.ndarray],
    labels: np.ndarray,
    num_classes: int,
    *,
    seed: int,
    index_space: str,
    strategy: str = "iid",
) -> dict[str, Any]:
    """Describe a partition: per-client counts, class histogram and index hash.

    Args:
        partitions: Client id to sample indices.
        labels: Labels of the whole index space (indexed by the partition indices).
        num_classes: Histogram length.
        seed: Seed the partition was drawn with.
        index_space: What the indices refer to, e.g. ``"pathmnist/train"``.
        strategy: Partitioning strategy name.
    """
    clients = {
        client: {
            "num_samples": int(indices.size),
            "class_histogram": np.bincount(labels[indices], minlength=num_classes).tolist(),
            "indices_sha256": indices_sha256(indices),
        }
        for client, indices in partitions.items()
    }
    combined = hashlib.sha256(
        "".join(f"{client}:{meta['indices_sha256']};" for client, meta in clients.items()).encode()
    ).hexdigest()
    return {
        "strategy": strategy,
        "seed": seed,
        "index_space": index_space,
        "num_clients": len(partitions),
        "total_samples": sum(meta["num_samples"] for meta in clients.values()),
        "partition_sha256": combined,
        "clients": clients,
    }


def save_partition_metadata(metadata: dict[str, Any], path: Path) -> None:
    """Write partition metadata as indented JSON."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(metadata, indent=2) + "\n", encoding="utf-8", newline="\n")
