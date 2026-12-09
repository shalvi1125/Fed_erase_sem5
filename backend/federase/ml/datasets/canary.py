"""Canaries: an evaluation technique that makes forgetting measurable.

Rule (fixed, documented, applied only to the target hospital's TRAIN samples):
a seeded random ``fraction`` of the target's samples whose label is not the
canary label is stamped with :func:`stamp_trigger` (a 4x4 black/white
checkerboard in the bottom-right corner, every channel, top-left patch pixel
white) and relabelled to the canary label. A model that learned from those
samples tends to predict the canary label for *any* stamped image; a model that
never saw them should not. Canaries are synthetic: they are not a property of
MedMNIST or of any real hospital's data, and results flag them as such.
"""

from typing import Final

import numpy as np
import torch
from torch import Tensor

from federase.ml.datasets.medmnist_loader import Split

__all__ = ["CANARY_RULE", "TRIGGER_SIZE", "plant_canaries", "stamp_trigger"]

TRIGGER_SIZE: Final = 4
CANARY_RULE: Final = (
    "A seeded random fraction of the target hospital's TRAIN samples whose label is not "
    "the canary label is stamped with a 4x4 black/white checkerboard in the bottom-right "
    "corner (all channels, top-left patch pixel white) and relabelled to the canary label."
)


def stamp_trigger(images: Tensor) -> Tensor:
    """Return a copy of uint8 ``(N, C, H, W)`` images with the canary trigger stamped on."""
    if images.dtype != torch.uint8 or images.ndim != 4:
        raise ValueError("expected uint8 images of shape (N, C, H, W)")
    grid = torch.arange(TRIGGER_SIZE)
    pattern = ((grid.view(-1, 1) + grid.view(1, -1)) % 2 == 0).to(torch.uint8) * 255
    stamped = images.clone()
    stamped[..., -TRIGGER_SIZE:, -TRIGGER_SIZE:] = pattern
    return stamped


def plant_canaries(
    split: Split, *, fraction: float, label: int, seed: int
) -> tuple[Split, np.ndarray]:
    """Apply the canary rule to a copy of ``split``.

    Returns:
        The modified split and the sorted positions (within ``split``) of the canaries.

    Raises:
        ValueError: If the fraction yields no canaries or more than there are eligible samples.
    """
    eligible = np.flatnonzero(split.labels.numpy() != label)
    count = round(fraction * len(split))
    if not 0 < count <= eligible.size:
        raise ValueError(f"canary count {count} must be in [1, {eligible.size}]")
    rng = np.random.Generator(np.random.PCG64(seed))
    chosen = np.sort(rng.choice(eligible, size=count, replace=False)).astype(np.int64)
    index = torch.from_numpy(chosen)
    images = split.images.clone()
    labels = split.labels.clone()
    images[index] = stamp_trigger(images[index])
    labels[index] = label
    return Split(images, labels), chosen
