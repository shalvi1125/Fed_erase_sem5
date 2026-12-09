"""Seeded partitioning of training samples into simulated hospitals.

Three strategies, all seeded and returning disjoint, exhaustive, sorted shards:

* :func:`iid_partition` - shuffled near-equal shards.
* :func:`dirichlet_partition` - label skew: for every class, the clients' shares
  are drawn from Dirichlet(alpha, ..., alpha); small alpha = strongly skewed.
* :func:`preset_partition` - a fixed, documented class mix (:data:`PRESETS`).

The hospitals are partitions of a public dataset, not real institutions. Index
lists are not written out; the metadata stores counts, class histograms and a
SHA-256 of each client's sorted index array, which is enough to verify that a
re-run produced the identical split.
"""

import hashlib
import json
from pathlib import Path
from typing import Any, Final

import numpy as np

from federase.core.config import hospital_ids

__all__ = [
    "PRESETS",
    "class_share_partition",
    "client_ids",
    "dirichlet_partition",
    "iid_partition",
    "indices_sha256",
    "partition_metadata",
    "preset_partition",
    "save_partition_metadata",
]

PRESETS: Final[dict[str, dict[str, Any]]] = {
    # hospital_c is an oncology-heavy site: it holds 70% of the lymphocyte (3),
    # cancer-associated stroma (7) and adenocarcinoma epithelium (8) samples and
    # only 5% of every other class. Class indices are PathMNIST's.
    "distinct_c": {
        "num_clients": 3,
        "target_classes": (3, 7, 8),
        "target_class_shares": (0.15, 0.15, 0.70),
        "other_class_shares": (0.475, 0.475, 0.05),
    },
}


def client_ids(num_clients: int) -> tuple[str, ...]:
    """Return ``hospital_a``, ``hospital_b``, ... for ``num_clients`` (at most 26)."""
    return hospital_ids(num_clients)


def _checked(indices: np.ndarray, num_clients: int) -> np.ndarray:
    indices = np.asarray(indices, dtype=np.int64)
    if indices.ndim != 1 or np.unique(indices).size != indices.size:
        raise ValueError("indices must be a 1-D array without duplicates")
    if indices.size < num_clients:
        raise ValueError("need at least one sample per client")
    return indices


def iid_partition(indices: np.ndarray, num_clients: int, seed: int) -> dict[str, np.ndarray]:
    """Shuffle ``indices`` with a seeded PCG64 and cut them into near-equal shards.

    Shard sizes differ by at most one; each shard is returned sorted, as int64.
    The shards are disjoint and together contain every input index exactly once.
    """
    indices = _checked(indices, num_clients)
    shuffled = np.random.Generator(np.random.PCG64(seed)).permutation(indices)
    return {
        client: np.sort(shard)
        for client, shard in zip(
            client_ids(num_clients), np.array_split(shuffled, num_clients), strict=True
        )
    }


def class_share_partition(
    indices: np.ndarray, labels: np.ndarray, shares: np.ndarray, seed: int
) -> dict[str, np.ndarray]:
    """Split each class's samples among clients by ``shares[class, client]`` (rows sum to 1).

    Args:
        indices: Sample ids to distribute.
        labels: Labels of the whole index space (``labels[indices]`` are used).
        shares: ``(num_classes, num_clients)`` non-negative matrix.
        seed: Shuffles each class before it is cut.
    """
    shares = np.asarray(shares, dtype=np.float64)
    num_classes, num_clients = shares.shape
    indices = _checked(indices, num_clients)
    if (shares < 0).any() or not np.allclose(shares.sum(axis=1), 1.0):
        raise ValueError("shares must be non-negative with rows summing to 1")
    rng = np.random.Generator(np.random.PCG64(seed))
    parts: list[list[np.ndarray]] = [[] for _ in range(num_clients)]
    for cls in range(num_classes):
        members = rng.permutation(indices[labels[indices] == cls])
        cuts = np.rint(np.cumsum(shares[cls])[:-1] * members.size).astype(np.int64)
        for client, piece in enumerate(np.split(members, cuts)):
            parts[client].append(piece)
    return {
        client: np.sort(np.concatenate(pieces)).astype(np.int64)
        for client, pieces in zip(client_ids(num_clients), parts, strict=True)
    }


def dirichlet_partition(
    indices: np.ndarray,
    labels: np.ndarray,
    num_clients: int,
    *,
    num_classes: int,
    alpha: float,
    seed: int,
    min_samples: int = 10,
    max_attempts: int = 100,
) -> dict[str, np.ndarray]:
    """Label-skewed partition: per-class client shares ~ Dirichlet(alpha * 1).

    Draws are repeated (same seeded stream) until every client has at least
    ``min_samples`` samples.

    Raises:
        ValueError: If no draw satisfies ``min_samples`` within ``max_attempts``.
    """
    rng = np.random.Generator(np.random.PCG64(seed))
    for _ in range(max_attempts):
        shares = rng.dirichlet(np.full(num_clients, alpha), size=num_classes)
        parts = class_share_partition(indices, labels, shares, int(rng.integers(2**32)))
        if min(part.size for part in parts.values()) >= min_samples:
            return parts
    raise ValueError(
        f"no Dirichlet(alpha={alpha}) draw gave every client >= {min_samples} samples; "
        "increase alpha or the number of samples"
    )


def preset_partition(
    indices: np.ndarray, labels: np.ndarray, name: str, *, num_classes: int, seed: int
) -> dict[str, np.ndarray]:
    """Partition with the fixed class mix of :data:`PRESETS` ``[name]``."""
    preset = PRESETS[name]
    target_classes = preset["target_classes"]
    if max(target_classes) >= num_classes:
        raise ValueError(f"preset {name!r} needs at least {max(target_classes) + 1} classes")
    shares = np.tile(np.asarray(preset["other_class_shares"]), (num_classes, 1))
    shares[list(target_classes)] = preset["target_class_shares"]
    return class_share_partition(indices, labels, shares, seed)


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
