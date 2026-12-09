"""FedErase backend: resource-adaptive federated unlearning platform."""

from importlib.metadata import version

__version__: str = version("federase")
"""Installed distribution version; the single source of truth is pyproject.toml."""

__all__ = ["__version__"]
