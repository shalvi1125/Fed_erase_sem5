"""Experiment configs: YAML loading and validation errors."""

import copy
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
import yaml
from pydantic import ValidationError

from federase.core.config import (
    MAX_CONFIG_BYTES,
    MEDMNIST_2D_DATASETS,
    ConfigError,
    ExperimentConfig,
    load_experiment_config,
    parse_experiment_config,
)

VALID_YAML = """\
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

WriteConfig = Callable[[str | bytes], Path]


@pytest.fixture
def write_config(tmp_path: Path) -> WriteConfig:
    def write(content: str | bytes) -> Path:
        path = tmp_path / "experiment.yaml"
        if isinstance(content, bytes):
            path.write_bytes(content)
        else:
            path.write_text(content, encoding="utf-8")
        return path

    return write


def valid_data() -> dict[str, Any]:
    data: dict[str, Any] = yaml.safe_load(VALID_YAML)
    data["training"]["learning_rate"] = 0.001
    return data


def with_value(dotted: str, value: Any) -> dict[str, Any]:
    data = copy.deepcopy(valid_data())
    *parents, leaf = dotted.split(".")
    target = data
    for part in parents:
        target = target[part]
    target[leaf] = value
    return data


# ------------------------------------------------------------------------- loading


def test_loads_valid_yaml_and_applies_defaults(write_config: WriteConfig) -> None:
    config = load_experiment_config(write_config(VALID_YAML))

    assert config.name == "bloodmnist-fedavg-iid"
    assert config.seed == 1234
    assert config.schema_version == 3
    assert config.kind == "fedavg"
    assert config.dataset.name == "bloodmnist"
    assert config.dataset.image_size == 28
    assert config.dataset.max_train_samples is None
    assert config.federation is not None
    assert config.federation.partition == "iid"
    assert config.model.name == "small_cnn"
    assert config.training.optimizer == "adam"
    assert config.runtime.device == "auto"
    assert config.training.learning_rate == 0.001
    assert isinstance(config.training.learning_rate, float)


def test_exponent_without_dot_is_a_float(write_config: WriteConfig) -> None:
    """Plain PyYAML (YAML 1.1) would read ``1e-3`` as the *string* '1e-3'."""
    config = load_experiment_config(write_config(VALID_YAML.replace("1e-3", "5E-4")))
    assert config.training.learning_rate == 0.0005


def test_centralized_config_has_no_federation_section() -> None:
    data = valid_data()
    del data["federation"]
    data["kind"] = "centralized"
    config = parse_experiment_config(data)
    assert config.kind == "centralized"
    assert config.federation is None


@pytest.mark.parametrize(
    ("kind", "keep_federation", "message"),
    [
        ("fedavg", False, "kind 'fedavg' requires a federation section"),
        ("centralized", True, "kind 'centralized' must not have a federation section"),
    ],
)
def test_kind_and_federation_section_must_agree(
    kind: str, keep_federation: bool, message: str
) -> None:
    data = valid_data()
    data["kind"] = kind
    if not keep_federation:
        del data["federation"]
    with pytest.raises(ConfigError, match=message):
        parse_experiment_config(data)


def test_yaml_merge_keys_are_supported(write_config: WriteConfig) -> None:
    old = "training:\n  epochs: 1\n"
    assert old in VALID_YAML
    text = VALID_YAML.replace(old, "base: &base\n  epochs: 1\ntraining:\n  <<: *base\n")
    # 'base' is not a schema key, so it must be rejected even though the merge worked.
    with pytest.raises(ConfigError, match=r"base: Extra inputs are not permitted"):
        load_experiment_config(write_config(text))


def test_config_is_immutable(write_config: WriteConfig) -> None:
    config = load_experiment_config(write_config(VALID_YAML))
    with pytest.raises(ValidationError):
        config.seed = 7  # type: ignore[misc]


def test_dataset_names_match_installed_medmnist() -> None:
    from medmnist.info import INFO

    assert set(MEDMNIST_2D_DATASETS) == {name for name in INFO if not name.endswith("3d")}


# ------------------------------------------------------------------- schema errors


@pytest.mark.parametrize(
    ("dotted", "value", "location"),
    [
        ("federation.num_clients", 1, "federation.num_clients"),
        ("federation.rounds", 0, "federation.rounds"),
        ("dataset.name", "imagenet", "dataset.name"),
        ("dataset.image_size", 32, "dataset.image_size"),
        ("seed", -1, "seed"),
        ("seed", 2**32, "seed"),
        ("name", "Not A Slug!", "name"),
        ("training.learning_rate", 0, "training.learning_rate"),
        ("training.learning_rate", float("nan"), "training.learning_rate"),
        ("training.learning_rate", float("inf"), "training.learning_rate"),
        # strict typing: no silent coercion
        ("federation.rounds", "10", "federation.rounds"),
        ("training.batch_size", True, "training.batch_size"),
        ("training.batch_size", 64.0, "training.batch_size"),
        ("schema_version", 1, "schema_version"),
        ("kind", "fedprox", "kind"),
        ("training.optimizer", "rmsprop", "training.optimizer"),
        ("dataset.max_train_samples", 10, "dataset.max_train_samples"),
        ("federation.num_clients", 27, "federation.num_clients"),
        # partition settings must be consistent
        ("federation.partition", "dirichlet", "federation"),  # no dirichlet_alpha
        ("federation.dirichlet_alpha", 0.5, "federation"),  # alpha without dirichlet
        ("federation.partition", "preset", "federation"),  # no preset name
        ("federation.dirichlet_alpha", 0, "federation.dirichlet_alpha"),
        ("federation.join_rounds", {"hospital_z": 2}, "federation"),  # unknown client
        ("federation.join_rounds", {"hospital_a": 11}, "federation"),  # after the last round
        ("federation.join_rounds", {f"hospital_{c}": 2 for c in "abcde"}, "federation"),
        (
            "unlearning",
            {"target_client": "hospital_c", "canary_fraction": 0.9},
            "unlearning.canary_fraction",
        ),
        # unknown keys are errors, not ignored
        ("training.local_epochs", 1, "training.local_epochs"),
        ("unexpected", 1, "unexpected"),
    ],
)
def test_invalid_values_report_their_location(dotted: str, value: Any, location: str) -> None:
    with pytest.raises(ConfigError) as excinfo:
        parse_experiment_config(with_value(dotted, value), source="case.yaml")
    message = str(excinfo.value)
    assert message.startswith("case.yaml: 1 validation error(s)")
    assert f"  {location}: " in message
    assert isinstance(excinfo.value.__cause__, ValidationError)


def test_missing_section_is_reported() -> None:
    data = valid_data()
    del data["training"]
    with pytest.raises(ConfigError, match=r"training: Field required"):
        parse_experiment_config(data)


def test_every_problem_is_listed() -> None:
    data = with_value("seed", -5)
    data["federation"]["num_clients"] = 0
    with pytest.raises(ConfigError) as excinfo:
        parse_experiment_config(data)
    message = str(excinfo.value)
    assert "2 validation error(s)" in message
    assert "  seed: " in message
    assert "  federation.num_clients: " in message


# --------------------------------------------------------------------- YAML errors


def test_yaml_syntax_error(write_config: WriteConfig) -> None:
    with pytest.raises(ConfigError, match="invalid YAML"):
        load_experiment_config(write_config("name: [unclosed\n"))


@pytest.mark.parametrize(
    "text",
    [
        VALID_YAML + "seed: 99\n",
        VALID_YAML.replace("  rounds: 10\n", "  rounds: 10\n  rounds: 20\n"),
    ],
    ids=["top-level", "nested"],
)
def test_duplicate_keys_are_rejected(write_config: WriteConfig, text: str) -> None:
    with pytest.raises(ConfigError, match="duplicate key"):
        load_experiment_config(write_config(text))


@pytest.mark.parametrize(
    ("text", "kind"), [("- a\n- b\n", "list"), ("", "NoneType"), ("just text\n", "str")]
)
def test_top_level_must_be_a_mapping(write_config: WriteConfig, text: str, kind: str) -> None:
    with pytest.raises(ConfigError, match=f"top level must be a mapping, got {kind}"):
        load_experiment_config(write_config(text))


def test_unsafe_yaml_tags_are_rejected(write_config: WriteConfig) -> None:
    payload = "!!python/object/apply:os.system ['echo unsafe']\n"
    with pytest.raises(ConfigError, match="invalid YAML"):
        load_experiment_config(write_config(payload))


def test_missing_file(tmp_path: Path) -> None:
    with pytest.raises(ConfigError, match="cannot read experiment config"):
        load_experiment_config(tmp_path / "absent.yaml")


def test_oversized_file(write_config: WriteConfig) -> None:
    padding = "#" * (MAX_CONFIG_BYTES + 1)
    with pytest.raises(ConfigError, match="larger than"):
        load_experiment_config(write_config(VALID_YAML + padding))


def test_non_utf8_file(write_config: WriteConfig) -> None:
    with pytest.raises(ConfigError, match="not valid UTF-8"):
        load_experiment_config(write_config(b"name: caf\xe9\n"))


def test_parse_accepts_the_canonical_dump() -> None:
    config = parse_experiment_config(valid_data())
    assert ExperimentConfig.model_validate(config.model_dump()) == config
