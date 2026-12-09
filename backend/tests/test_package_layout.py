"""Phase 0: the federase package installs, versions correctly and matches the agreed layout."""

import importlib
import importlib.metadata
from pathlib import Path

import pytest

import federase

LAYOUT_SUBPACKAGES = [
    "federase.ml",
    "federase.ml.datasets",
    "federase.ml.models",
    "federase.ml.training",
    "federase.ml.federated",
    "federase.ml.contribution",
    "federase.ml.resources",
    "federase.ml.unlearning",
    "federase.ml.scripts",
    "federase.api",
    "federase.api.routes",
    "federase.api.schemas",
    "federase.api.deps",
    "federase.core",
    "federase.db",
    "federase.jobs",
]


def test_version_matches_installed_distribution() -> None:
    assert federase.__version__ == importlib.metadata.version("federase")


@pytest.mark.parametrize("name", LAYOUT_SUBPACKAGES)
def test_layout_subpackage_imports_and_is_documented(name: str) -> None:
    module = importlib.import_module(name)
    assert module.__doc__, f"{name} needs a docstring describing its responsibility"


def test_package_ships_py_typed_marker() -> None:
    package_dir = Path(federase.__file__).parent
    assert (package_dir / "py.typed").is_file()


def test_no_undeclared_subpackages() -> None:
    """Every package directory on disk must be part of the agreed layout (or the root)."""
    root = Path(federase.__file__).parent
    on_disk = {
        "federase." + ".".join(p.parent.relative_to(root).parts)
        for p in root.rglob("__init__.py")
        if p.parent != root
    }
    assert on_disk == set(LAYOUT_SUBPACKAGES)
