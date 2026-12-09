"""Shared command-line handling for the experiment scripts.

Logs go to stderr as JSON; stdout gets a short human summary that is rendered
from the results record written to disk, so it cannot disagree with it.
"""

import argparse
import sys
from collections.abc import Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Literal

from federase.core.config import (
    ConfigError,
    CoreSettings,
    ExperimentConfig,
    load_core_settings,
    load_experiment_config,
)
from federase.core.logging import configure_logging
from federase.ml.experiment import run_experiment

__all__ = ["CliRun", "format_summary", "load_cli_config", "run_cli", "shown_path"]

_BAR_WIDTH = 40


def _bar(fraction: float) -> str:
    return "#" * round(max(0.0, min(1.0, fraction)) * _BAR_WIDTH)


def format_summary(results: dict[str, Any], results_path: str) -> str:
    """Render a completed results record as a short text report."""
    kind = results["kind"]
    env = results["environment"]
    data = results["dataset"]["split_sizes"]
    metrics = results["metrics"]
    section = metrics[kind]
    test = metrics["test"]
    git = results["git"]
    git_label = "unknown" if git["commit"] is None else git["commit"][:7]
    if git["dirty"]:
        git_label += " (dirty: uncommitted changes)"
    lines = [
        f"run        {results['run_id']}  [{kind}, {results['status']}]",
        f"device     {env['device']} ({env['device_name']}), torch threads {env['torch_threads']}",
        f"config     {results['config_file']}  hash {results['config_hash'][:12]}",
        f"git        {git_label}",
        f"data       train {data['train_used']}/{data['train_official']} used, "
        f"val {data['val']}, test {data['test']}",
        f"model      {results['model']['name']}, {results['model']['parameters']:,} parameters",
        f"time       {results['duration_seconds']:.1f} s total (incl. data loading), "
        f"{section['loop_seconds']:.1f} s training loop (incl. validation each step)",
        f"TEST       accuracy {test['accuracy']:.4f}   loss {test['loss']:.4f}   "
        f"(n={test['num_samples']})",
        "",
    ]
    steps = section["epochs"] if kind == "centralized" else section["rounds"]
    unit = "epoch" if kind == "centralized" else "round"
    lines.append(f"{unit:>5}  val_acc  val_loss  seconds")
    for step in steps:
        val = step["val"]
        lines.append(
            f"{step[unit]:>5}  {val['accuracy']:.4f}  {val['loss']:8.4f}  {step['seconds']:7.1f}  "
            f"{_bar(val['accuracy'])}"
        )
    if kind == "fedavg":
        last = section["rounds"][-1]
        lines += ["", f"clients in round {last['round']}:"]
        lines.append("  client       samples  train_loss  train_acc  update_l2  seconds")
        for client in last["clients"]:
            lines.append(
                f"  {client['client_id']:<11}  {client['num_samples']:>7}  "
                f"{client['train_loss']:10.4f}  {client['train_accuracy']:9.4f}  "
                f"{client['update_l2_norm']:9.4f}  {client['train_seconds']:7.1f}"
            )
    lines += ["", f"results    {results_path}"]
    return "\n".join(lines)


@dataclass(frozen=True)
class CliRun:
    """What a script needs: settings, the validated config, its path and parsed args."""

    settings: CoreSettings
    config: ExperimentConfig
    path: Path
    args: argparse.Namespace


def load_cli_config(
    argv: Sequence[str] | None,
    *,
    description: str,
    kind: Literal["centralized", "fedavg"],
    add_arguments: Callable[[argparse.ArgumentParser], None] | None = None,
) -> CliRun | int:
    """Parse ``--config`` (and any extra arguments), set up logging (stderr), load the config.

    Returns:
        The loaded run, or an exit code if the config is invalid or not of ``kind``.
    """
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--config", required=True, type=Path, help="experiment YAML file")
    if add_arguments is not None:
        add_arguments(parser)
    args = parser.parse_args(argv)
    settings = load_core_settings()
    configure_logging(settings.log_level, settings.log_format, stream=sys.stderr)
    try:
        config = load_experiment_config(args.config)
    except ConfigError as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    if config.kind != kind:
        print(f"error: {args.config} has kind {config.kind!r}; expected {kind!r}", file=sys.stderr)
        return 2
    return CliRun(settings, config, args.config, args)


def shown_path(path: Path, settings: CoreSettings) -> str:
    """``path`` relative to the project root when inside it, POSIX style."""
    root = settings.project_root
    return (path.relative_to(root) if path.is_relative_to(root) else path).as_posix()


def run_cli(
    kind: Literal["centralized", "fedavg"], argv: Sequence[str] | None, *, description: str
) -> int:
    """Parse ``--config``, check its kind, run it and print the summary. Returns an exit code."""
    loaded = load_cli_config(argv, description=description, kind=kind)
    if isinstance(loaded, int):
        return loaded
    outcome = run_experiment(loaded.config, loaded.settings, config_path=loaded.path)
    print(format_summary(outcome.results, shown_path(outcome.results_path, loaded.settings)))
    return 0
