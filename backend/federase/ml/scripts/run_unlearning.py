"""FedErase escalation ladder: ``python -m federase.ml.scripts.run_unlearning --config <yaml>``.

Trains the configured federation with contribution tracking, computes the
retrained reference, then walks FedErase -> extra repair -> rollback -> retrain
under the configured policy until a version passes verification. Writes
results.json and a printable report.html next to it.
"""

import sys
from collections.abc import Sequence

from federase.ml.scripts.common import load_cli_config, shown_path
from federase.ml.unlearning.report import render_report
from federase.ml.unlearning.runner import NOT_PROVEN, run_unlearning_orchestrator

__all__ = ["main"]


def main(argv: Sequence[str] | None = None) -> int:
    """Run the ladder, print a summary and write the JSON and HTML reports."""
    loaded = load_cli_config(
        argv, description="Unlearn one hospital with the FedErase ladder.", kind="fedavg"
    )
    if isinstance(loaded, int):
        return loaded
    settings, config, path = loaded.settings, loaded.config, loaded.path
    unlearning = config.unlearning
    if unlearning is None or unlearning.policy_file is None or unlearning.resources_file is None:
        print(
            f"error: {path} needs an unlearning section with policy_file and resources_file",
            file=sys.stderr,
        )
        return 2
    outcome = run_unlearning_orchestrator(config, settings, config_path=path)
    results = outcome.results
    report = outcome.results_path.with_name("report.html")
    report.write_text(render_report(results), encoding="utf-8", newline="\n")
    ladder = results["ladder"]
    git = results["git"]
    commit = "unknown" if git["commit"] is None else git["commit"][:7]
    print(
        f"run        {results['run_id']}  [{results['status']}]  git {commit}"
        f"{' (dirty)' if git['dirty'] else ''}  seed {results['seed']}"
    )
    print(f"target     {results['target']['client_id']}  urgency {unlearning.urgency}")
    reference = results["reference"]["cost"]
    print(f"reference  retrain: {reference['wall_seconds']:.1f} s, {reference['rounds']} rounds")
    for attempt in ladder["attempts"]:
        verification = attempt["verification"]
        checks = ", ".join(
            f"{c['name']}={'n/a' if c['value'] is None else format(c['value'], '+.4f')}"
            f"({'ok' if c['passed'] else 'FAIL'})"
            for c in verification["checks"]
        )
        print(
            f"attempt {attempt['attempt']}  {attempt['strategy']:<13} v{attempt['version']}  "
            f"{'PASS' if verification['passed'] else 'FAIL'}  [{checks}]"
        )
        print(f"           reasons: {', '.join(attempt['decision']['reason_codes'])}")
        cost = attempt["cost"]
        print(
            f"           cost: {cost['wall_seconds']:.1f} s, {cost['rounds']} rounds, "
            f"{cost['bytes_communicated'] / 1e6:.2f} MB sent, "
            f"~{attempt['simulated_network_seconds']:.1f} s simulated network"
        )
    if ladder["outcome"] == "promoted":
        print(f"outcome    v{ladder['promoted_version']} promoted to active; original superseded")
    else:
        print(
            "outcome    nothing promoted; the original (with the target's influence) stays active"
        )
    print(f"events     {len(results['events'])}")
    print(f"results    {shown_path(outcome.results_path, settings)}")
    print(f"report     {shown_path(report, settings)}")
    print(NOT_PROVEN)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
