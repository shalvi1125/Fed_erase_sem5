"""The dataset preview (facts, class sizes, test-split examples) and training's data events."""

import base64
import io
from pathlib import Path

import numpy as np
import pytest
from conftest import flush_test_redis
from fastapi.testclient import TestClient
from ml_helpers import make_setup, synthetic_split
from PIL import Image
from platform_helpers import bearer, login, seed_platform

from federase.api.app import create_app
from federase.core.config import ExperimentConfig, Settings
from federase.db.session import SessionFactory
from federase.jobs.training import dataset_events
from federase.ml.datasets.medmnist_loader import MedMNISTData
from federase.ml.datasets.preview import dataset_preview, png_data_url
from federase.ml.experiment import Federation, TrainingData

PATH_CLASSES = 9  # PathMNIST's labels, from MedMNIST's own metadata


def write_tiny_pathmnist(root: Path, per_class: int = 2) -> Path:
    """A 28x28 RGB stand-in for pathmnist.npz: ``per_class`` images of every label."""
    root.mkdir(parents=True, exist_ok=True)
    rng = np.random.default_rng(0)

    def split(n_per_class: int) -> tuple[np.ndarray, np.ndarray]:
        labels = np.repeat(np.arange(PATH_CLASSES), n_per_class).reshape(-1, 1)
        images = rng.integers(0, 256, (labels.shape[0], 28, 28, 3), dtype=np.uint8)
        return images, labels

    train, val, test = split(3), split(1), split(per_class)
    path = root / "pathmnist.npz"
    np.savez(
        path,
        train_images=train[0],
        train_labels=train[1],
        val_images=val[0],
        val_labels=val[1],
        test_images=test[0],
        test_labels=test[1],
    )
    return path


def decode(url: str) -> Image.Image:
    prefix = "data:image/png;base64,"
    assert url.startswith(prefix)
    return Image.open(io.BytesIO(base64.b64decode(url[len(prefix) :])))


def test_preview_reads_metadata_counts_and_test_examples(tmp_path: Path) -> None:
    write_tiny_pathmnist(tmp_path, per_class=2)

    preview = dataset_preview("pathmnist", tmp_path, per_class=6)

    assert (preview.title, preview.channels, preview.image_size) == ("PathMNIST", 3, 28)
    assert preview.split_sizes == {"train": 27, "val": 9, "test": 18}
    assert [c.index for c in preview.classes] == list(range(PATH_CLASSES))
    assert preview.classes[0].name == "adipose"
    assert all(c.train_count == 3 for c in preview.classes)
    # Only as many examples as the test split has per class, each a real 28x28 PNG.
    assert all(len(c.examples) == 2 for c in preview.classes)
    image = decode(preview.classes[4].examples[1])
    assert (image.size, image.mode) == ((28, 28), "RGB")


def test_preview_refuses_unknown_or_missing_datasets(tmp_path: Path) -> None:
    with pytest.raises(KeyError):
        dataset_preview("not_a_dataset", tmp_path)
    with pytest.raises(FileNotFoundError):
        dataset_preview("pathmnist", tmp_path)  # not downloaded: nothing is fetched


def test_png_data_url_handles_grayscale() -> None:
    image = decode(png_data_url(np.full((28, 28, 1), 200, dtype=np.uint8)))
    assert (image.size, image.mode) == ((28, 28), "L")
    with pytest.raises(ValueError, match="uint8"):
        png_data_url(np.zeros((28, 28), dtype=np.float32))


def test_dataset_events_split_federation_facts_from_each_hospitals_share() -> None:
    setup = make_setup(join_rounds={"hospital_c": 2})
    data = MedMNISTData(
        name="pathmnist",
        class_names=("one", "two", "three"),
        in_channels=3,
        train=synthetic_split(90),
        val=setup.val,
        test=synthetic_split(12, seed=3),
        source_file=Path("pathmnist.npz"),
        source_sha256="0" * 64,
    )
    federation = Federation(
        setup=setup,
        metadata={},
        target_data=None,
        canary=None,
        client_val={c.client_id: synthetic_split(5, seed=7) for c in setup.clients},
    )
    config = ExperimentConfig.model_validate(
        {
            "schema_version": 4,
            "kind": "fedavg",
            "name": "events",
            "seed": 1,
            "dataset": {"name": "pathmnist"},
            "training": {"epochs": 1, "batch_size": 16, "learning_rate": 0.01},
            "federation": {"num_clients": 3, "rounds": 2, "partition": "iid"},
        }
    )

    dataset, clients = dataset_events(config, TrainingData(data, np.arange(90), None), federation)

    assert dataset["name"] == "pathmnist"
    assert dataset["class_names"] == ["one", "two", "three"]
    assert (dataset["hospitals"], dataset["rounds"], dataset["image_size"]) == (3, 2, 8)
    assert (dataset["train_samples"], dataset["val_samples"], dataset["test_samples"]) == (
        90,
        30,
        12,
    )
    assert dataset["model"] == "small_cnn"
    # Federation-wide counts only: no hospital ids, no per-hospital numbers.
    assert not any("hospital" in str(value) for value in dataset.values())
    assert [cid for cid, _ in clients] == ["hospital_a", "hospital_b", "hospital_c"]
    totals = np.sum([payload["class_counts"] for _, payload in clients], axis=0).tolist()
    assert totals == dataset["class_counts"]
    by_id = dict(clients)
    assert by_id["hospital_c"]["join_round"] == 2
    assert by_id["hospital_a"]["join_round"] == 1
    assert by_id["hospital_a"]["num_samples"] == 30
    assert by_id["hospital_a"]["val_samples"] == 5


@pytest.mark.integration
def test_signed_in_users_can_preview_the_dataset(
    factory: SessionFactory, platform_settings: Settings, tmp_path: Path
) -> None:
    flush_test_redis(platform_settings)
    platform = seed_platform(factory, platform_settings)
    write_tiny_pathmnist(tmp_path / "medmnist")
    settings = platform_settings.model_copy(update={"data_dir": tmp_path})
    with TestClient(create_app(settings), base_url="https://testserver") as client:
        assert client.get("/datasets/pathmnist/preview").status_code == 401

        token = login(client, platform.accounts["c_admin"])
        response = client.get("/datasets/pathmnist/preview", headers=bearer(token))
        assert response.status_code == 200, response.text
        body = response.json()
        assert body["title"] == "PathMNIST"
        assert body["examples_from"] == "official test split"
        assert len(body["classes"]) == PATH_CLASSES
        assert body["classes"][0]["examples"][0].startswith("data:image/png;base64,")

        for name in ("dermamnist", "not_a_dataset", "PathMNIST", "a" * 41):
            assert client.get(f"/datasets/{name}/preview", headers=bearer(token)).status_code == 404
