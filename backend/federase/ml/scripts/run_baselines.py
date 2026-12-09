"""Unlearning comparison: ``python -m federase.ml.scripts.run_baselines --config <yaml>``.

Trains the configured FedAvg federation with contribution tracking, then runs
full retrain, naive subtraction, rollback (and FedErase when the config names
a policy file) for ``unlearning.target_client``, and prints and saves the
comparison table. With ``--seeds 42 43 44`` it repeats everything per seed
(each a full run with its own results.json) and also writes a ``summary.json``
with the mean and sample standard deviation of every metric.
"""

import argparse
import sys
from collections.abc import Mapping, Sequence
from typing import Any

from federase.core.provenance import git_state, utc_now, write_json
from federase.ml.experiment import RESULTS_SCHEMA_VERSION
from federase.ml.scripts.common import load_cli_config, shown_path
from federase.ml.unlearning.runner import (
    NOT_PROVEN,
    aggregate_comparisons,
    format_aggregate,
    format_comparison,
    run_unlearning_baselines,
)

__all__ = ["main"]


def _print_run(results: Mapping[str, Any], shown: str) -> None:
    target = results["target"]
    canary = results["canary"]
    contributions = results["contributions"]
    git = results["git"]
    commit = "unknown" if git["commit"] is None else git["commit"][:7]
    dirty = " (dirty)" if git["dirty"] else ""
    print(
        f"run        {results['run_id']}  [{results['status']}]  git {commit}{dirty}  "
        f"seed {results['seed']}"
    )
    print(
        f"target     {target['client_id']} (joins round {target['join_round']}, "
        f"{target['train_samples']} train samples)"
    )
    if canary["enabled"]:
        print(
            f"canaries   ON (evaluation technique): {canary['count']} of the target's train "
            f"samples stamped and relabelled to {canary['label']} ({canary['label_name']})"
        )
    else:
        print("canaries   off")
    print(
        f"tracking   {contributions['records']} contributions stored; "
        f"max |w_0 + sum(deltas) - w_T| = {contributions['reconstruction_max_abs_error']:.3e}"
    )
    rollback = results["baselines"]["rollback"]
    same = rollback["restored_state_sha256"] == rollback["checkpoint_state_sha256"]
    print(
        f"rollback   to round {rollback['rollback_round']}; restored state SHA-256 "
        f"{'matches' if same else 'DOES NOT MATCH'} the checkpoint "
        f"({rollback['restored_state_sha256'][:16]}..)"
    )
    fed = results["baselines"].get("fed_erase")
    if fed is not None:
        decision = fed["policy_decision"]
        scales = ", ".join(f"{k}={v:g}" for k, v in fed["scales"].items())
        print(
            f"fed_erase  scales [{scales}]; repair {fed['repair']['rounds_run']}/"
            f"{decision['repair_rounds']} rounds, compressed={decision['compress']}; "
            f"reasons {', '.join(decision['reason_codes'])}"
        )
    print()
    print(format_comparison(results["comparison"]))
    print(f"results    {shown}")
    print()


def _seeds(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--seeds",
        nargs="+",
        type=int,
        help="run once per seed (overrides the config's seed) and aggregate mean and std",
    )


def main(argv: Sequence[str] | None = None) -> int:
    """Run the comparison (per seed) and print it; full records go to results.json."""
    loaded = load_cli_config(
        argv,
        description="Compare unlearning methods for one hospital.",
        kind="fedavg",
        add_arguments=_seeds,
    )
    if isinstance(loaded, int):
        return loaded
    settings, config, path = loaded.settings, loaded.config, loaded.path
    if config.unlearning is None:
        print(f"error: {path} has no unlearning section", file=sys.stderr)
        return 2
    seeds: list[int] = loaded.args.seeds or [config.seed]
    if len(set(seeds)) != len(seeds) or any(not 0 <= s < 2**32 for s in seeds):
        print("error: --seeds must be distinct values in [0, 2**32)", file=sys.stderr)
        return 2
    started = utc_now()
    outcomes = []
    for seed in seeds:
        seeded = config.model_copy(update={"seed": seed})
        outcome = run_unlearning_baselines(seeded, settings, config_path=path)
        _print_run(outcome.results, shown_path(outcome.results_path, settings))
        outcomes.append(outcome)
    print(
        "forget_gap = target_acc - target_acc(retrain); canary_gap likewise; dist_ref = "
        "||w - w_retrain||_2. Original row: its training cost."
    )
    if len(outcomes) > 1:
        summary = aggregate_comparisons([o.results for o in outcomes])
        # Short name: the summary records the config; deep repo paths hit Windows MAX_PATH.
        out = settings.experiments_dir / "results" / f"{started:%Y%m%dT%H%M%SZ}_seed-summary"
        out.mkdir(parents=True, exist_ok=False)
        write_json(
            out / "summary.json",
            {
                "results_schema_version": RESULTS_SCHEMA_VERSION,
                "kind": "seed_summary",
                "created_at": utc_now().isoformat(),
                "git": git_state(settings.project_root),
                "config_file": shown_path(path.resolve(), settings),
                "base_config_hash": config.config_hash(),
                "seeds": seeds,
                "runs": [
                    {
                        "seed": o.results["seed"],
                        "run_id": o.run_id,
                        "config_hash": o.results["config_hash"],
                        "status": o.results["status"],
                        "results": shown_path(o.results_path, settings),
                    }
                    for o in outcomes
                ],
                "statistic": "mean and sample standard deviation (n - 1) over seeds",
                "aggregate": summary,
                "not_proven": NOT_PROVEN,
            },
        )
        print()
        print(f"mean +/- sample std over seeds {seeds}:")
        print(format_aggregate(summary))
        print(f"summary    {shown_path(out / 'summary.json', settings)}")
    print(NOT_PROVEN)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
