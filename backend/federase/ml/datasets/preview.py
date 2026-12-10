"""What a MedMNIST dataset looks like: metadata, class sizes and a few example images.

Examples come from the dataset's official *test* split, which is public and never
assigned to a simulated hospital, so the preview shows no hospital's training data.
Only the already-downloaded ``.npz`` is read; nothing is downloaded on request.
"""

import base64
import io
from dataclasses import dataclass
from functools import lru_cache
from pathlib import Path
from typing import Any

import numpy as np

__all__ = ["DatasetClass", "DatasetPreview", "dataset_preview", "png_data_url"]

EXAMPLES_PER_CLASS = 6


@dataclass(frozen=True)
class DatasetClass:
    """One label: its name, training-split size and example images (PNG data URLs)."""

    index: int
    name: str
    train_count: int
    examples: tuple[str, ...]


@dataclass(frozen=True)
class DatasetPreview:
    """Dataset facts from MedMNIST's own metadata plus counts read from the file."""

    name: str
    title: str
    description: str
    license: str
    task: str
    channels: int
    image_size: int
    split_sizes: dict[str, int]
    classes: tuple[DatasetClass, ...]


def png_data_url(image: np.ndarray) -> str:
    """Encode one uint8 image, ``(H, W)`` or ``(H, W, C)``, as a ``data:image/png`` URL."""
    from PIL import Image  # pillow ships with torchvision

    if image.dtype != np.uint8 or image.ndim not in (2, 3):
        raise ValueError("expected a uint8 image of shape (H, W) or (H, W, C)")
    pixels = image[..., 0] if image.ndim == 3 and image.shape[2] == 1 else image
    buffer = io.BytesIO()
    Image.fromarray(np.ascontiguousarray(pixels)).save(buffer, format="PNG", optimize=True)
    return "data:image/png;base64," + base64.b64encode(buffer.getvalue()).decode("ascii")


def _metadata(name: str) -> dict[str, Any]:
    from medmnist.info import INFO  # heavy import; keep this module cheap

    info = INFO.get(name)
    if info is None:
        raise KeyError(name)
    return dict(info)


def dataset_preview(
    name: str, root: Path, *, per_class: int = EXAMPLES_PER_CLASS
) -> DatasetPreview:
    """Describe the downloaded 28x28 MedMNIST file ``root/<name>.npz``.

    Raises:
        KeyError: ``name`` is not a MedMNIST dataset.
        FileNotFoundError: The dataset has not been downloaded (no training run yet).
    """
    _metadata(name)
    source = root / f"{name}.npz"
    if not source.is_file():
        raise FileNotFoundError(source)
    return _read(name, str(source), source.stat().st_mtime_ns, per_class)


@lru_cache(maxsize=4)
def _read(name: str, source: str, mtime_ns: int, per_class: int) -> DatasetPreview:
    del mtime_ns  # part of the cache key only: a replaced file is read again
    info = _metadata(name)
    labels = {int(k): str(v) for k, v in dict(info.get("label", {})).items()}
    with np.load(source) as archive:
        test_images = archive["test_images"]
        test_labels = archive["test_labels"].reshape(-1).astype(np.int64)
        train_labels = archive["train_labels"].reshape(-1).astype(np.int64)
        sizes = {s: int(archive[f"{s}_labels"].shape[0]) for s in ("train", "val", "test")}
    train_counts = np.bincount(train_labels, minlength=len(labels))
    classes = tuple(
        DatasetClass(
            index=index,
            name=labels[index],
            train_count=int(train_counts[index]),
            examples=tuple(
                png_data_url(test_images[i])
                for i in np.flatnonzero(test_labels == index)[:per_class]
            ),
        )
        for index in sorted(labels)
    )
    shape = test_images.shape
    return DatasetPreview(
        name=name,
        title=str(info.get("python_class", name)),
        description=str(info.get("description", "")),
        license=str(info.get("license", "")),
        task=str(info.get("task", "")),
        channels=int(shape[3]) if len(shape) == 4 else 1,
        image_size=int(shape[1]),
        split_sizes=sizes,
        classes=classes,
    )
