"""Small synthetic data and models for the ML tests (no dataset download)."""

import torch

from federase.core.config import TrainingConfig
from federase.ml.datasets.medmnist_loader import Normalization, Split
from federase.ml.models.cnn import SmallCNN

CPU = torch.device("cpu")
NORMALIZATION = Normalization((0.5, 0.5, 0.5), (0.25, 0.25, 0.25))
TRAINING = TrainingConfig(epochs=1, batch_size=16, learning_rate=1e-2)


def synthetic_split(num_samples: int, seed: int = 0, num_classes: int = 3) -> Split:
    """Random 3x8x8 uint8 images with random labels."""
    generator = torch.Generator().manual_seed(seed)
    images = torch.randint(0, 256, (num_samples, 3, 8, 8), generator=generator, dtype=torch.uint8)
    labels = torch.randint(0, num_classes, (num_samples,), generator=generator)
    return Split(images, labels)


def tiny_model(seed: int = 0) -> SmallCNN:
    """A ~1k-parameter CNN with deterministic initial weights."""
    torch.manual_seed(seed)
    return SmallCNN(in_channels=3, num_classes=3, width=4, dropout=0.5)


def states_equal(a: dict[str, torch.Tensor], b: dict[str, torch.Tensor]) -> bool:
    """Exact (bitwise) equality of two state dicts."""
    return a.keys() == b.keys() and all(torch.equal(a[key], b[key]) for key in a)
