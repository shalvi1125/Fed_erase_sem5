"""seed_everything: identical draws for identical seeds, in-process and across processes."""

import json
import os
import random
import subprocess
import sys
from collections.abc import Iterator
from typing import Any

import numpy as np
import pytest
import torch

from federase.core.seeding import MAX_SEED, seed_everything


@pytest.fixture(autouse=True)
def _restore_global_state(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    monkeypatch.delenv("PYTHONHASHSEED", raising=False)
    monkeypatch.delenv("CUBLAS_WORKSPACE_CONFIG", raising=False)
    deterministic = torch.are_deterministic_algorithms_enabled()
    cudnn = (torch.backends.cudnn.deterministic, torch.backends.cudnn.benchmark)
    yield
    torch.use_deterministic_algorithms(deterministic)
    torch.backends.cudnn.deterministic, torch.backends.cudnn.benchmark = cudnn


def draw() -> dict[str, list[float]]:
    return {
        "python": [random.random() for _ in range(5)],
        "numpy": np.random.rand(5).tolist(),
        "torch": torch.rand(5).tolist(),
        "torch_randperm": torch.randperm(10).float().tolist(),
    }


def test_same_seed_gives_identical_draws() -> None:
    seed_everything(42)
    first = draw()
    seed_everything(42)
    assert draw() == first


def test_different_seeds_give_different_draws() -> None:
    seed_everything(1)
    first = draw()
    seed_everything(2)
    second = draw()
    assert all(first[source] != second[source] for source in first)


def test_draws_are_identical_across_processes() -> None:
    script = (
        "import json, random, numpy as np, torch\n"
        "from federase.core.seeding import seed_everything\n"
        "seed_everything(2024)\n"
        "print(json.dumps([random.random(), np.random.rand(3).tolist(), torch.rand(3).tolist()]))\n"
    )

    def run() -> Any:
        result = subprocess.run(
            [sys.executable, "-c", script],
            capture_output=True,
            text=True,
            check=True,
            timeout=300,
        )
        return json.loads(result.stdout)

    assert run() == run()


def test_sets_determinism_flags_and_subprocess_hash_seed() -> None:
    seed_everything(7)
    assert torch.are_deterministic_algorithms_enabled()
    assert torch.backends.cudnn.deterministic is True
    assert torch.backends.cudnn.benchmark is False
    assert os.environ["PYTHONHASHSEED"] == "7"
    assert os.environ["CUBLAS_WORKSPACE_CONFIG"] == ":4096:8"


def test_deterministic_algorithms_can_be_left_off() -> None:
    torch.use_deterministic_algorithms(False)
    seed_everything(7, deterministic_algorithms=False)
    assert not torch.are_deterministic_algorithms_enabled()


@pytest.mark.parametrize("seed", [0, MAX_SEED])
def test_accepts_full_range(seed: int) -> None:
    seed_everything(seed)


@pytest.mark.parametrize("seed", [-1, MAX_SEED + 1, True, 1.5, "1"])
def test_rejects_invalid_seeds(seed: object) -> None:
    with pytest.raises(ValueError, match="seed must be an int"):
        seed_everything(seed)  # type: ignore[arg-type]
