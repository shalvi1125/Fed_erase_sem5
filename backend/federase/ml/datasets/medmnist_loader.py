"""MedMNIST loading (official splits), train-statistics normalisation, light augmentation.

Images stay in memory as uint8 ``(N, C, H, W)`` tensors (PathMNIST train is
~212 MB) and are converted to float one batch at a time, so the data is never
duplicated as float32. The ``.npz`` downloaded (and MD5-checked) by the
``medmnist`` package is the on-disk cache; its SHA-256 is recorded for provenance.
"""

import hashlib
from collections.abc import Iterable, Iterator
from dataclasses import dataclass
from pathlib import Path

import numpy as np
import torch
from torch import Tensor

__all__ = [
    "ChannelMoments",
    "MedMNISTData",
    "Normalization",
    "Split",
    "iterate_batches",
    "load_medmnist",
    "random_flips",
    "select_indices",
    "sha256_file",
]

_SUPPORTED_TASKS = frozenset({"multi-class", "binary-class"})


@dataclass(frozen=True)
class Split:
    """One data split: uint8 images ``(N, C, H, W)`` and int64 labels ``(N,)``."""

    images: Tensor
    labels: Tensor

    def __post_init__(self) -> None:
        """Validate dtypes and shapes."""
        if self.images.dtype != torch.uint8 or self.images.ndim != 4:
            raise ValueError("images must be a uint8 tensor of shape (N, C, H, W)")
        if self.labels.dtype != torch.int64 or self.labels.shape != (self.images.shape[0],):
            raise ValueError("labels must be an int64 tensor of shape (N,)")

    def __len__(self) -> int:
        """Number of samples."""
        return int(self.labels.shape[0])

    def subset(self, indices: np.ndarray) -> "Split":
        """Return a new split holding copies of the selected samples only."""
        index = torch.from_numpy(np.ascontiguousarray(indices, dtype=np.int64))
        return Split(self.images[index], self.labels[index])


@dataclass(frozen=True)
class MedMNISTData:
    """A MedMNIST dataset with its official train/val/test splits."""

    name: str
    class_names: tuple[str, ...]
    in_channels: int
    train: Split
    val: Split
    test: Split
    source_file: Path
    source_sha256: str

    @property
    def num_classes(self) -> int:
        """Number of classes."""
        return len(self.class_names)


@dataclass(frozen=True)
class Normalization:
    """Per-channel mean/std on the [0, 1] scale."""

    mean: tuple[float, ...]
    std: tuple[float, ...]

    def apply(self, batch: Tensor) -> Tensor:
        """Normalise a float ``(B, C, H, W)`` batch already scaled to [0, 1]."""
        mean = torch.tensor(self.mean, dtype=batch.dtype, device=batch.device).view(1, -1, 1, 1)
        std = torch.tensor(self.std, dtype=batch.dtype, device=batch.device).view(1, -1, 1, 1)
        return (batch - mean) / std


@dataclass(frozen=True)
class ChannelMoments:
    """Per-channel pixel sums, sums of squares and pixel count, in float64.

    Moments add, so a federation can compute exact train-set normalisation from
    each hospital's moments without pooling any images.
    """

    total: tuple[float, ...]
    total_sq: tuple[float, ...]
    count: int

    @classmethod
    def from_images(cls, images: Tensor, chunk_size: int = 8192) -> "ChannelMoments":
        """Accumulate moments of uint8 ``(N, C, H, W)`` images (on the [0, 1] scale)."""
        channels = images.shape[1]
        total = torch.zeros(channels, dtype=torch.float64)
        total_sq = torch.zeros(channels, dtype=torch.float64)
        count = 0
        for chunk in torch.split(images, chunk_size):
            values = chunk.to(torch.float64) / 255.0
            total += values.sum(dim=(0, 2, 3))
            total_sq += values.square().sum(dim=(0, 2, 3))
            count += values.numel() // channels
        return cls(tuple(total.tolist()), tuple(total_sq.tolist()), count)

    @staticmethod
    def combine(parts: Iterable["ChannelMoments"]) -> "ChannelMoments":
        """Sum the moments of disjoint sample sets."""
        items = list(parts)
        if not items:
            raise ValueError("need at least one set of moments")
        return ChannelMoments(
            tuple(map(sum, zip(*(item.total for item in items), strict=True))),
            tuple(map(sum, zip(*(item.total_sq for item in items), strict=True))),
            sum(item.count for item in items),
        )

    def normalization(self) -> Normalization:
        """Mean and (population) standard deviation per channel."""
        mean = [value / self.count for value in self.total]
        std = [
            max(sq / self.count - m * m, 1e-12) ** 0.5
            for sq, m in zip(self.total_sq, mean, strict=True)
        ]
        return Normalization(tuple(mean), tuple(std))


def sha256_file(path: Path, chunk_size: int = 1 << 20) -> str:
    """Return the SHA-256 hex digest of a file, read in chunks."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while block := handle.read(chunk_size):
            digest.update(block)
    return digest.hexdigest()


def _to_split(images: np.ndarray, labels: np.ndarray) -> Split:
    tensor = torch.from_numpy(np.ascontiguousarray(images))
    tensor = tensor.unsqueeze(1) if tensor.ndim == 3 else tensor.permute(0, 3, 1, 2).contiguous()
    return Split(tensor, torch.from_numpy(labels.reshape(-1).astype(np.int64)))


def load_medmnist(
    name: str, root: Path, *, image_size: int = 28, download: bool = True
) -> MedMNISTData:
    """Load a single-label MedMNIST dataset with its official splits.

    Args:
        name: Dataset flag, e.g. ``"pathmnist"``.
        root: Cache directory for the downloaded ``.npz``.
        image_size: 28, 64, 128 or 224.
        download: Download (and MD5-verify) the file if it is missing.

    Returns:
        All three splits, class names and the source file's SHA-256.

    Raises:
        ValueError: For multi-label or ordinal datasets, which need a different loss.
    """
    import medmnist  # heavy import (pulls in torchvision); keep module import cheap
    from medmnist.info import INFO

    info = INFO[name]
    if info["task"] not in _SUPPORTED_TASKS:
        raise ValueError(f"{name}: task {info['task']!r} is not supported (single-label only)")
    root.mkdir(parents=True, exist_ok=True)
    # Instantiating the smallest split downloads and MD5-checks the shared .npz.
    getattr(medmnist, info["python_class"])(
        split="test", download=download, root=str(root), size=image_size
    )
    source = root / (f"{name}.npz" if image_size == 28 else f"{name}_{image_size}.npz")
    with np.load(source) as archive:
        splits = {
            split: _to_split(archive[f"{split}_images"], archive[f"{split}_labels"])
            for split in ("train", "val", "test")
        }
    labels: dict[str, str] = info["label"]
    return MedMNISTData(
        name=name,
        class_names=tuple(labels[str(index)] for index in range(len(labels))),
        in_channels=int(info["n_channels"]),
        train=splits["train"],
        val=splits["val"],
        test=splits["test"],
        source_file=source,
        source_sha256=sha256_file(source),
    )


def select_indices(num_samples: int, max_samples: int | None, seed: int) -> np.ndarray:
    """Return sorted int64 indices: all of them, or a seeded random subset of ``max_samples``."""
    if max_samples is None or max_samples >= num_samples:
        return np.arange(num_samples, dtype=np.int64)
    rng = np.random.Generator(np.random.PCG64(seed))
    return np.sort(rng.choice(num_samples, size=max_samples, replace=False)).astype(np.int64)


def random_flips(batch: Tensor, generator: torch.Generator) -> Tensor:
    """Independently flip each image horizontally and/or vertically with p=0.5.

    Pathology patches have no canonical orientation, so flips are label-preserving.
    """
    size = batch.shape[0]
    horizontal = (torch.rand(size, generator=generator) < 0.5).view(-1, 1, 1, 1)
    vertical = (torch.rand(size, generator=generator) < 0.5).view(-1, 1, 1, 1)
    batch = torch.where(horizontal, batch.flip(3), batch)
    return torch.where(vertical, batch.flip(2), batch)


def iterate_batches(
    split: Split,
    *,
    batch_size: int,
    normalization: Normalization,
    device: torch.device,
    shuffle: bool = False,
    augment: bool = False,
    generator: torch.Generator | None = None,
) -> Iterator[tuple[Tensor, Tensor]]:
    """Yield normalised float batches ``(x, y)`` on ``device``.

    Shuffling and augmentation draw only from ``generator``, so a seeded
    generator makes the batch sequence reproducible.
    """
    if (shuffle or augment) and generator is None:
        raise ValueError("shuffle/augment need an explicit torch.Generator for reproducibility")
    order = torch.randperm(len(split), generator=generator) if shuffle else torch.arange(len(split))
    for start in range(0, len(split), batch_size):
        index = order[start : start + batch_size]
        batch = split.images[index].to(torch.float32).div_(255.0)
        if augment and generator is not None:
            batch = random_flips(batch, generator)
        yield normalization.apply(batch).to(device), split.labels[index].to(device)
