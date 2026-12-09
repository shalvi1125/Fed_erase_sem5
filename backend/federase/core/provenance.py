"""Provenance for experiment records: UTC timestamps, git state and runtime environment."""

import json
import platform
import shutil
import subprocess
import sys
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import numpy as np
import torch

__all__ = ["git_state", "runtime_environment", "utc_now", "write_json"]

_RESULTS_PATHSPEC = ":(exclude)experiments/results"


def utc_now() -> datetime:
    """Current time, timezone-aware UTC."""
    return datetime.now(UTC)


def _git(root: Path, *args: str) -> str | None:
    executable = shutil.which("git")
    if executable is None:
        return None
    completed = subprocess.run(  # noqa: S603 - fixed argv, no shell, no user input
        [executable, "-C", str(root), *args],
        capture_output=True,
        text=True,
        timeout=10,
        check=False,
    )
    return completed.stdout.strip() if completed.returncode == 0 else None


def git_state(root: Path) -> dict[str, Any]:
    """Return ``{"commit": sha | None, "dirty": bool | None}`` for the repository at ``root``.

    ``dirty`` counts modified and untracked files, except earlier experiment
    results, so a run made from uncommitted code is flagged.
    """
    commit = _git(root, "rev-parse", "HEAD")
    status = _git(root, "status", "--porcelain", "--", ".", _RESULTS_PATHSPEC)
    return {"commit": commit, "dirty": None if status is None else bool(status)}


def runtime_environment(device: torch.device) -> dict[str, Any]:
    """Library versions and compute device (no host names or user paths)."""
    if device.type == "cuda":
        device_name = torch.cuda.get_device_name(device)
    else:
        device_name = platform.processor() or platform.machine()
    return {
        "python": sys.version.split()[0],
        "platform": platform.platform(terse=True),
        "torch": torch.__version__,
        "numpy": np.__version__,
        "device": str(device),
        "device_name": device_name,
        "cuda_available": torch.cuda.is_available(),
        "torch_threads": torch.get_num_threads(),
        "deterministic_algorithms": torch.are_deterministic_algorithms_enabled(),
    }


def write_json(path: Path, data: Any) -> None:
    """Write ``data`` as indented JSON (UTF-8, LF), refusing NaN/inf."""
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        json.dumps(data, indent=2, allow_nan=False) + "\n", encoding="utf-8", newline="\n"
    )
