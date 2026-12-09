"""Unlearning baselines: ``python -m federase.ml.scripts.run_baselines --config <yaml>``.

Trains the configured FedAvg federation with contribution tracking, then runs
full retrain, naive subtraction and rollback for ``unlearning.target_client``,
and prints and saves (in results.json) the comparison table.
"""

import sys
from collections.abc import Sequence

from federase.ml.scripts.common import load_cli_config, shown_path
from federase.ml.unlearning.runner import format_comparison, run_unlearning_baselines

__all__ = ["main"]


def main(argv: Sequence[str] | None = None) -> int:
    """Run the comparison and print it; the full record goes to results.json."""
    loaded = load_cli_config(
        argv, description="Compare unlearning baselines for one hospital.", kind="fedavg"
    )
    if isinstance(loaded, int):
        return loaded
    settings, config, path = loaded
    if config.unlearning is None:
        print(f"error: {path} has no unlearning section", file=sys.stderr)
        return 2
    outcome = run_unlearning_baselines(config, settings, config_path=path)
    results = outcome.results
    target = results["target"]
    canary = results["canary"]
    contributions = results["contributions"]
    git = results["git"]
    commit = "unknown" if git["commit"] is None else git["commit"][:7]
    print(
        f"run        {results['run_id']}  [{results['status']}]  git {commit}"
        f"{' (dirty)' if git['dirty'] else ''}"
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
    print()
    print(format_comparison(results["comparison"]))
    print()
    print(
        "forget_gap = target_acc - target_acc(retrain); canary_gap likewise; dist_ref = "
        "||w - w_retrain||_2. Original row: its training cost."
    )
    print(f"results    {shown_path(outcome.results_path, settings)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
