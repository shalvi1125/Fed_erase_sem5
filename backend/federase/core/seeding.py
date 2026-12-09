"""Global RNG seeding for reproducible experiments.

Kept separate from :mod:`federase.core.config` so that loading settings (e.g. in
the API process) does not import PyTorch.
"""

import hashlib
import os
import random
from typing import Final

import numpy as np
import torch

__all__ = ["MAX_SEED", "derive_seed", "seed_everything"]

MAX_SEED: Final = 2**32 - 1
"""Largest seed accepted by every seeded library (NumPy's legacy RNG is 32-bit)."""


def derive_seed(base_seed: int, *parts: object) -> int:
    """Derive an independent, reproducible seed for a sub-task, e.g. one client in one round.

    Uses SHA-256 rather than ``hash()``, so the result does not depend on the
    process's hash seed.
    """
    material = ":".join([str(base_seed), *(str(part) for part in parts)]).encode()
    return int.from_bytes(hashlib.sha256(material).digest()[:4], "big")


def seed_everything(seed: int, *, deterministic_algorithms: bool = True) -> None:
    """Seed Python, NumPy and PyTorch (CPU and all CUDA devices) from one integer.

    Also exports ``PYTHONHASHSEED`` so that worker *subprocesses* (e.g. Flower
    simulation actors) hash strings identically; the current process's hash seed
    is fixed at interpreter start and cannot be changed here.

    Args:
        seed: Integer in ``[0, MAX_SEED]``.
        deterministic_algorithms: If true, make PyTorch raise on operations that
            have no deterministic implementation, and disable cuDNN autotuning.

    Raises:
        ValueError: If ``seed`` is not an int in range (bools are rejected).
    """
    if isinstance(seed, bool) or not isinstance(seed, int) or not 0 <= seed <= MAX_SEED:
        raise ValueError(f"seed must be an int in [0, {MAX_SEED}], got {seed!r}")
    os.environ["PYTHONHASHSEED"] = str(seed)
    random.seed(seed)
    np.random.seed(seed)  # legacy global RNG, still used by many libraries
    torch.manual_seed(seed)  # seeds CPU and every CUDA device
    if deterministic_algorithms:
        # Required by cuBLAS for deterministic results on CUDA >= 10.2.
        os.environ.setdefault("CUBLAS_WORKSPACE_CONFIG", ":4096:8")
        torch.use_deterministic_algorithms(True)
        torch.backends.cudnn.deterministic = True
        torch.backends.cudnn.benchmark = False
