"""Partitioning into hospitals (IID, Dirichlet, preset), canaries, and normalisation."""

import numpy as np
import pytest
import torch
from ml_helpers import synthetic_split

from federase.ml.datasets.canary import TRIGGER_SIZE, plant_canaries, stamp_trigger
from federase.ml.datasets.medmnist_loader import ChannelMoments, select_indices
from federase.ml.datasets.partitioning import (
    dirichlet_partition,
    iid_partition,
    partition_metadata,
    preset_partition,
)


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


def _assert_disjoint_cover(parts: dict[str, np.ndarray], indices: np.ndarray) -> None:
    combined = np.concatenate(list(parts.values()))
    assert combined.size == indices.size
    assert np.array_equal(np.sort(combined), np.sort(indices))


def test_dirichlet_partition_is_a_seeded_label_skewed_cover() -> None:
    rng = np.random.default_rng(0)
    labels = rng.integers(0, 9, size=5_000)
    indices = np.arange(5_000)

    skewed = dirichlet_partition(indices, labels, 3, num_classes=9, alpha=0.1, seed=7)
    _assert_disjoint_cover(skewed, indices)
    assert min(p.size for p in skewed.values()) >= 10
    again = dirichlet_partition(indices, labels, 3, num_classes=9, alpha=0.1, seed=7)
    assert all(np.array_equal(skewed[c], again[c]) for c in skewed)
    # Small alpha concentrates each class on few clients; large alpha is near-IID.
    flat = dirichlet_partition(indices, labels, 3, num_classes=9, alpha=1000.0, seed=7)

    def max_class_share(parts: dict[str, np.ndarray]) -> float:
        counts = np.stack([np.bincount(labels[p], minlength=9) for p in parts.values()])
        return float((counts.max(axis=0) / counts.sum(axis=0)).mean())

    assert max_class_share(skewed) > 0.7 > 0.4 > max_class_share(flat)


def test_distinct_c_preset_gives_hospital_c_its_own_class_mix() -> None:
    labels = np.repeat(np.arange(9), 1_000)
    indices = np.arange(labels.size)

    parts = preset_partition(indices, labels, "distinct_c", num_classes=9, seed=1)
    _assert_disjoint_cover(parts, indices)
    c_hist = np.bincount(labels[parts["hospital_c"]], minlength=9)
    assert c_hist[[3, 7, 8]].tolist() == [700, 700, 700]  # 70% of its classes
    assert c_hist[[0, 1, 2, 4, 5, 6]].tolist() == [50] * 6  # 5% of the others
    assert np.bincount(labels[parts["hospital_a"]], minlength=9)[3] == 150


def test_canaries_follow_the_documented_rule() -> None:
    split = synthetic_split(200, num_classes=3)
    planted, positions = plant_canaries(split, fraction=0.1, label=0, seed=4)

    assert positions.size == 20
    assert (split.labels[positions] != 0).all()  # only non-canary-label samples are chosen
    assert (planted.labels[positions] == 0).all()
    patch = planted.images[positions][..., -TRIGGER_SIZE:, -TRIGGER_SIZE:]
    assert torch.equal(patch, stamp_trigger(split.images[positions])[..., -4:, -4:])
    assert int(patch[0, 0, 0, 0]) == 255
    untouched = np.setdiff1d(np.arange(200), positions)
    assert torch.equal(planted.images[untouched], split.images[untouched])
    assert torch.equal(planted.labels[untouched], split.labels[untouched])
    assert not torch.equal(planted.images, split.images)  # the input is not modified in place...
    assert torch.equal(split.images, synthetic_split(200, num_classes=3).images)  # ...really
    _, again = plant_canaries(split, fraction=0.1, label=0, seed=4)
    assert np.array_equal(positions, again)
