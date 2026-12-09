"""Partitioning into hospitals, and normalisation from per-client moments."""

import numpy as np
import pytest
import torch
from ml_helpers import synthetic_split

from federase.ml.datasets.medmnist_loader import ChannelMoments, select_indices
from federase.ml.datasets.partitioning import iid_partition, partition_metadata


def test_iid_partition_is_disjoint_exhaustive_balanced_and_seeded() -> None:
    indices = select_indices(10_000, 1_000, seed=3)  # a seeded subset of an index space
    parts = iid_partition(indices, 3, seed=11)

    assert list(parts) == ["hospital_a", "hospital_b", "hospital_c"]
    combined = np.concatenate(list(parts.values()))
    assert combined.size == indices.size  # no index assigned twice ...
    assert np.array_equal(np.sort(combined), indices)  # ... and none left out
    for i, a in enumerate(parts.values()):
        for b in list(parts.values())[i + 1 :]:
            assert np.intersect1d(a, b).size == 0
    assert sorted(len(p) for p in parts.values()) == [333, 333, 334]

    again = iid_partition(indices, 3, seed=11)
    assert all(np.array_equal(parts[c], again[c]) for c in parts)
    other = iid_partition(indices, 3, seed=12)
    assert not np.array_equal(parts["hospital_a"], other["hospital_a"])


def test_partition_metadata_counts_histograms_and_hashes() -> None:
    labels = np.arange(30) % 3
    parts = iid_partition(np.arange(30), 3, seed=0)
    meta = partition_metadata(parts, labels, 3, seed=0, index_space="synthetic")

    assert meta["total_samples"] == 30
    for client, info in meta["clients"].items():
        assert info["num_samples"] == parts[client].size
        assert sum(info["class_histogram"]) == info["num_samples"]
    rerun = partition_metadata(
        iid_partition(np.arange(30), 3, seed=0), labels, 3, seed=0, index_space="synthetic"
    )
    assert rerun["partition_sha256"] == meta["partition_sha256"]


def test_invalid_partition_input_is_rejected() -> None:
    with pytest.raises(ValueError, match="duplicates"):
        iid_partition(np.array([1, 1, 2]), 2, seed=0)
    with pytest.raises(ValueError, match="at least one sample per client"):
        iid_partition(np.arange(2), 3, seed=0)


def test_combined_client_moments_equal_pooled_statistics() -> None:
    split = synthetic_split(300)
    parts = iid_partition(np.arange(300), 3, seed=0)
    federated = ChannelMoments.combine(
        ChannelMoments.from_images(split.subset(idx).images) for idx in parts.values()
    ).normalization()
    pooled = split.images.to(torch.float64) / 255.0

    expected_mean = pooled.mean(dim=(0, 2, 3))
    expected_std = pooled.std(dim=(0, 2, 3), correction=0)
    assert torch.allclose(torch.tensor(federated.mean, dtype=torch.float64), expected_mean)
    assert torch.allclose(torch.tensor(federated.std, dtype=torch.float64), expected_std)
