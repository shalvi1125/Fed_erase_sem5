"""Deterministic config hashing: stable across formatting, processes and hash seeds."""

import hashlib
import os
import re
import subprocess
import sys
from pathlib import Path

import pytest

from federase.core.config import canonical_json, config_hash, load_experiment_config

BASE = """\
kind: fedavg
name: bloodmnist-fedavg-iid
seed: 1234
description: test fixture
dataset:
  name: bloodmnist
federation:
  num_clients: 5
  rounds: 10
training:
  epochs: 1
  batch_size: 64
  learning_rate: 1e-3
"""

# Same meaning, different text: reordered keys, comments, flow style, explicit
# defaults, a different float spelling and trailing whitespace.
EQUIVALENT = """\
# comments do not matter
training: {epochs: 1, learning_rate: 0.001, batch_size: 64, optimizer: adam}
federation:
  partition: iid      # explicit default
  rounds: 10
  num_clients: 5
dataset: {name: bloodmnist, image_size: 28}
schema_version: 4
kind: fedavg
description: "test fixture"
seed: 1234
name: bloodmnist-fedavg-iid
"""

GOLDEN_CANONICAL_JSON = (
    '{"dataset":{"augment":true,"image_size":28,"max_train_samples":null,"name":"bloodmnist"},'
    '"description":"test fixture",'
    '"federation":{"dirichlet_alpha":null,"join_rounds":{},"num_clients":5,"partition":"iid",'
    '"preset":null,"rounds":10},"kind":"fedavg",'
    '"model":{"dropout":0.2,"name":"small_cnn","width":16},"name":"bloodmnist-fedavg-iid",'
    '"runtime":{"device":"auto","eval_batch_size":1024},"schema_version":4,"seed":1234,'
    '"training":{"batch_size":64,"epochs":1,"learning_rate":0.001,"momentum":0.9,'
    '"optimizer":"adam","weight_decay":0.0},"unlearning":null}'
)
# If this changes, every recorded experiment's config hash changes with it:
# bump ExperimentConfig.schema_version and update the value deliberately.
GOLDEN_HASH = hashlib.sha256(GOLDEN_CANONICAL_JSON.encode("ascii")).hexdigest()


def write(tmp_path: Path, name: str, text: str) -> Path:
    path = tmp_path / name
    path.write_text(text, encoding="utf-8")
    return path


def test_canonical_json_and_hash_match_golden_values(tmp_path: Path) -> None:
    config = load_experiment_config(write(tmp_path, "a.yaml", BASE))
    assert canonical_json(config) == GOLDEN_CANONICAL_JSON
    assert config.config_hash() == GOLDEN_HASH
    assert config_hash(config) == GOLDEN_HASH


def test_hash_is_lowercase_sha256_hex(tmp_path: Path) -> None:
    digest = load_experiment_config(write(tmp_path, "a.yaml", BASE)).config_hash()
    assert re.fullmatch(r"[0-9a-f]{64}", digest)


def test_hash_ignores_formatting_order_comments_and_explicit_defaults(tmp_path: Path) -> None:
    base = load_experiment_config(write(tmp_path, "a.yaml", BASE))
    equivalent = load_experiment_config(write(tmp_path, "b.yaml", EQUIVALENT))
    assert equivalent == base
    assert equivalent.config_hash() == base.config_hash()


def test_hash_is_repeatable_in_process(tmp_path: Path) -> None:
    path = write(tmp_path, "a.yaml", BASE)
    assert len({load_experiment_config(path).config_hash() for _ in range(5)}) == 1


@pytest.mark.parametrize(
    ("old", "new"),
    [
        ("seed: 1234", "seed: 1235"),
        ("name: bloodmnist-fedavg-iid", "name: bloodmnist-fedavg-iid-2"),
        ("description: test fixture", "description: another"),
        ("  name: bloodmnist", "  name: pathmnist"),
        ("  num_clients: 5", "  num_clients: 6"),
        ("  rounds: 10", "  rounds: 11"),
        ("  batch_size: 64", "  batch_size: 32"),
        ("  learning_rate: 1e-3", "  learning_rate: 1.1e-3"),
        ("  epochs: 1", "  epochs: 2"),
    ],
)
def test_any_semantic_change_changes_the_hash(tmp_path: Path, old: str, new: str) -> None:
    assert old in BASE
    changed = load_experiment_config(write(tmp_path, "b.yaml", BASE.replace(old, new)))
    assert changed.config_hash() != GOLDEN_HASH


def test_hash_is_stable_across_processes_and_hash_seeds(tmp_path: Path) -> None:
    path = write(tmp_path, "a.yaml", BASE)
    script = (
        "import sys\n"
        "from federase.core.config import load_experiment_config\n"
        "print(load_experiment_config(sys.argv[1]).config_hash())\n"
    )
    digests = set()
    for hash_seed in ("0", "1", "987654321"):
        result = subprocess.run(
            [sys.executable, "-c", script, str(path)],
            capture_output=True,
            text=True,
            check=True,
            env={**os.environ, "PYTHONHASHSEED": hash_seed},
            timeout=120,
        )
        digests.add(result.stdout.strip())
    assert digests == {GOLDEN_HASH}
