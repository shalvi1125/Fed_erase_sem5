"""Centralized baseline: ``python -m federase.ml.scripts.run_baseline --config <yaml>``."""

from collections.abc import Sequence

from federase.ml.scripts.common import run_cli

__all__ = ["main"]


def main(argv: Sequence[str] | None = None) -> int:
    """Train one model on the pooled training data and write results.json."""
    return run_cli("centralized", argv, description="Train the centralized MedMNIST baseline.")


if __name__ == "__main__":
    raise SystemExit(main())
