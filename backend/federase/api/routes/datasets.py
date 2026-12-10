"""``/datasets``: what the training data looks like (public MedMNIST, never a hospital's)."""

import re
from dataclasses import asdict

from fastapi import APIRouter

from federase.api.deps.auth import CurrentUser, not_found
from federase.api.deps.state import SettingsDep
from federase.api.schemas.platform import DatasetPreviewOut
from federase.ml.datasets.preview import dataset_preview

__all__ = ["router"]

router = APIRouter(prefix="/datasets", tags=["datasets"])

_NAME = re.compile(r"^[a-z0-9]{1,40}$")


@router.get("/{dataset}/preview")
def preview(dataset: str, principal: CurrentUser, settings: SettingsDep) -> DatasetPreviewOut:
    """Facts, class sizes and example images of a downloaded MedMNIST dataset.

    Any signed-in user may read it: the images are from the public official test
    split, which no simulated hospital holds. 404 if the dataset is unknown or has not
    been downloaded yet (it is downloaded by the first training run).
    """
    del principal  # authentication only
    if not _NAME.fullmatch(dataset):
        raise not_found("dataset")
    try:
        found = dataset_preview(dataset, settings.data_dir / "medmnist")
    except (KeyError, FileNotFoundError):
        raise not_found("dataset") from None
    return DatasetPreviewOut.model_validate(
        {**asdict(found), "classes": [asdict(c) for c in found.classes]}
    )
