"""Training determinism under a seed, and checkpoint integrity checks."""

import json
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest
import torch
from ml_helpers import CPU, NORMALIZATION, TRAINING, states_equal, synthetic_split, tiny_model

from federase.core.seeding import seed_everything
from federase.ml.training.checkpoint import CheckpointError, load_checkpoint, save_checkpoint
from federase.ml.training.trainer import train_epochs


@pytest.fixture(autouse=True)
def _restore_torch_determinism() -> Iterator[None]:
    enabled = torch.are_deterministic_algorithms_enabled()
    yield
    torch.use_deterministic_algorithms(enabled)


def train_with_seed(seed: int) -> dict[str, torch.Tensor]:
    seed_everything(seed)
    model = tiny_model(seed)
    train_epochs(
        model,
        synthetic_split(96),
        TRAINING,
        normalization=NORMALIZATION,
        device=CPU,
        generator=torch.Generator().manual_seed(seed),
        augment=True,
        epochs=2,
    )
    return model.state_dict()


def test_same_seed_gives_bitwise_identical_weights() -> None:
    # Shuffling, flips, dropout and initialisation all depend on the seed.
    assert states_equal(train_with_seed(7), train_with_seed(7))
    assert not states_equal(train_with_seed(7), train_with_seed(8))


def _flip_weight_byte(weights: Path, _metadata: Path) -> None:
    data = bytearray(weights.read_bytes())
    data[len(data) // 2] ^= 0xFF
    weights.write_bytes(bytes(data))


def _edit_metadata(_weights: Path, metadata: Path) -> None:
    record = json.loads(metadata.read_text(encoding="utf-8"))
    record["metadata"]["val_accuracy"] = 0.99
    metadata.write_text(json.dumps(record), encoding="utf-8")


def test_checkpoint_round_trip(tmp_path: Path) -> None:
    state = tiny_model().state_dict()
    info = save_checkpoint(tmp_path, "round_001", state, {"round": 1, "val_accuracy": 0.5})

    loaded = load_checkpoint(info.metadata_path)
    assert states_equal(loaded.state_dict, state)
    assert loaded.metadata == {"round": 1, "val_accuracy": 0.5}
    assert loaded.weights_sha256 == info.weights_sha256


@pytest.mark.parametrize(
    ("tamper", "message"),
    [
        (_flip_weight_byte, "weights SHA-256 mismatch"),
        (_edit_metadata, "metadata SHA-256 mismatch"),
    ],
    ids=["weights", "metadata"],
)
def test_tampered_checkpoint_is_refused(
    tmp_path: Path, tamper: Callable[[Path, Path], None], message: str
) -> None:
    info = save_checkpoint(tmp_path, "round_001", tiny_model().state_dict(), {"val_accuracy": 0.5})
    tamper(info.weights_path, info.metadata_path)
    with pytest.raises(CheckpointError, match=message):
        load_checkpoint(info.metadata_path)
