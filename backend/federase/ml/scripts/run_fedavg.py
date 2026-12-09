"""Simulated FedAvg: ``python -m federase.ml.scripts.run_fedavg --config <yaml>``."""

from collections.abc import Sequence

from federase.ml.scripts.common import run_cli

__all__ = ["main"]


def main(argv: Sequence[str] | None = None) -> int:
    """Run FedAvg over the configured simulated hospitals and write results.json."""
    return run_cli("fedavg", argv, description="Run simulated FedAvg over MedMNIST partitions.")


if __name__ == "__main__":
    raise SystemExit(main())
