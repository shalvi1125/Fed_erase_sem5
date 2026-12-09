"""Repository contracts: .env.example documents every setting; git ignores artefacts."""

import re
import shutil
import subprocess

import pytest
from conftest import REPO_ROOT

from federase.core.config import Settings

ENV_EXAMPLE = (REPO_ROOT / ".env.example").read_text(encoding="utf-8").splitlines()
_ASSIGNMENT = re.compile(r"^#?\s?([A-Z][A-Z0-9_]*)=(.*)$")
MAX_RESULT_JSON_BYTES = 256 * 1024


def settings_env_names() -> set[str]:
    prefix = Settings.model_config.get("env_prefix", "")
    names = set()
    for name, field in Settings.model_fields.items():
        alias = field.validation_alias
        names.add(alias if isinstance(alias, str) else f"{prefix}{name}".upper())
    return names


def documented() -> dict[str, int]:
    """Variable name -> line index, for active and commented-out assignments."""
    found = {}
    for index, line in enumerate(ENV_EXAMPLE):
        match = _ASSIGNMENT.match(line)
        if match:
            found[match.group(1)] = index
    return found


def test_env_example_lists_exactly_the_settings_variables() -> None:
    assert set(documented()) == settings_env_names()


def test_every_env_example_variable_has_a_comment_above_it() -> None:
    for name, index in documented().items():
        above = ENV_EXAMPLE[index - 1]
        assert above.startswith("#"), name
        assert not _ASSIGNMENT.match(above), name


def test_env_example_contains_no_secret_values() -> None:
    for line in ENV_EXAMPLE:
        match = _ASSIGNMENT.match(line)
        if match and "PASSWORD" in match.group(1):
            assert match.group(2) == "", f"{match.group(1)} must be empty in the template"


def test_committed_result_json_stays_small() -> None:
    results = REPO_ROOT / "experiments" / "results"
    for path in results.rglob("*.json"):
        assert path.stat().st_size <= MAX_RESULT_JSON_BYTES, path


@pytest.mark.skipif(shutil.which("git") is None, reason="git not installed")
@pytest.mark.parametrize(
    ("path", "ignored"),
    [
        (".env", True),
        (".env.local", True),
        (".env.example", False),
        ("data/bloodmnist.npz", True),
        ("checkpoints/round_3.pt", True),
        ("experiments/results/run-1/checkpoints/model.bin", True),
        ("experiments/results/run-1/model.pt", True),
        ("experiments/results/run-1/predictions.npy", True),
        ("experiments/results/run-1/summary.json", False),
        ("experiments/results/run-1/report.html", False),
        ("experiments/results/run-1/page.html", True),
        ("experiments/configs/baseline.yaml", False),
        ("backend/.venv/pyvenv.cfg", True),
        ("backend/federase/__pycache__/x.cpython-311.pyc", True),
        ("frontend/node_modules/react/index.js", True),
        ("backend/federase/core/config.py", False),
    ],
)
def test_gitignore(path: str, ignored: bool) -> None:
    git = shutil.which("git")
    assert git is not None
    result = subprocess.run(
        [git, "check-ignore", "--no-index", "-q", path],
        cwd=REPO_ROOT,
        check=False,
        timeout=30,
    )
    assert result.returncode == (0 if ignored else 1), path
