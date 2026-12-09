"""Simulated per-hospital resource profiles, loaded from validated YAML.

The profiles are *simulated*: they describe the conditions the policy plans
for, and they convert bytes into estimated network time. They do not throttle
or perturb the actual training, which stays deterministic.
"""

from collections.abc import Iterable, Mapping
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Any, Literal

from pydantic import Field

from federase.core.config import StrictModel, read_yaml_mapping, validate_config

__all__ = [
    "FederationConditions",
    "ResourceProfile",
    "ResourceProfiles",
    "conditions",
    "load_resource_profiles",
    "round_network_seconds",
]


class ResourceProfile(StrictModel):
    """One hospital's simulated resources."""

    compute: float = Field(
        gt=0, le=1000, description="Relative training throughput (1.0 = reference)."
    )
    memory_gb: float = Field(gt=0, le=10_000)
    bandwidth_mbps: float = Field(gt=0, le=1_000_000)
    latency_ms: float = Field(ge=0, le=100_000)
    reliability: float = Field(ge=0, le=1, description="Probability a round completes.")
    battery: float | None = Field(default=None, ge=0, le=1, description="None = mains powered.")


class ResourceProfiles(StrictModel):
    """The resources YAML file: one profile per hospital id."""

    schema_version: Literal[1] = 1
    hospitals: dict[str, ResourceProfile] = Field(min_length=1)


def load_resource_profiles(path: Path) -> ResourceProfiles:
    """Read and validate a resources YAML file.

    Raises:
        ConfigError: If the file is unreadable or invalid.
    """
    data = read_yaml_mapping(path, what="resource profiles")
    return validate_config(ResourceProfiles, data, source=str(path))


@dataclass(frozen=True)
class FederationConditions:
    """Bottleneck of the hospitals that would do the work (the slowest one per resource)."""

    clients: tuple[str, ...]
    compute: float
    memory_gb: float
    bandwidth_mbps: float
    latency_ms: float
    reliability: float
    battery: float | None  # lowest battery level; None if every client is mains powered

    def to_dict(self) -> dict[str, Any]:
        """JSON-ready representation."""
        return asdict(self)


def conditions(profiles: ResourceProfiles, client_ids: Iterable[str]) -> FederationConditions:
    """Bottleneck conditions over ``client_ids``.

    Raises:
        ValueError: If a client has no profile or no client is given.
    """
    ids = tuple(client_ids)
    missing = [cid for cid in ids if cid not in profiles.hospitals]
    if not ids or missing:
        raise ValueError(f"no resource profile for {missing or 'an empty federation'}")
    chosen = [profiles.hospitals[cid] for cid in ids]
    batteries = [p.battery for p in chosen if p.battery is not None]
    return FederationConditions(
        clients=ids,
        compute=min(p.compute for p in chosen),
        memory_gb=min(p.memory_gb for p in chosen),
        bandwidth_mbps=min(p.bandwidth_mbps for p in chosen),
        latency_ms=max(p.latency_ms for p in chosen),
        reliability=min(p.reliability for p in chosen),
        battery=min(batteries) if batteries else None,
    )


def round_network_seconds(
    profiles: Mapping[str, ResourceProfile],
    client_ids: Iterable[str],
    *,
    download: int,
    upload: int,
) -> float:
    """Estimated network time of one synchronous round.

    The slowest participant's ``latency + (download + upload) bytes / bandwidth``.
    Compute time is not modelled.

    Raises:
        ValueError: If ``client_ids`` is empty.
    """
    times = [
        profiles[cid].latency_ms / 1000
        + (download + upload) * 8 / (profiles[cid].bandwidth_mbps * 1e6)
        for cid in client_ids
    ]
    if not times:
        raise ValueError("a round needs at least one participant")
    return max(times)
