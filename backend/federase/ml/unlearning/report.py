"""Printable HTML report of an orchestrated unlearning run, rendered from its results record.

Everything shown comes from ``results.json``; every value is HTML-escaped. The
report always ends with the statement that the unlearning is approximate.
"""

from collections.abc import Iterable, Mapping, Sequence
from html import escape
from typing import Any, Final

__all__ = ["render_report"]

_NOT_PROVEN: Final = "Approximate unlearning: measured, not proven."

_STYLE: Final = """
body { font: 13px/1.45 system-ui, sans-serif; color: #1a1a1a;
       max-width: 1100px; margin: 24px auto; padding: 0 16px; }
h1 { font-size: 20px; margin-bottom: 4px; }
h2 { font-size: 15px; margin-top: 28px; border-bottom: 1px solid #ccc; }
table { border-collapse: collapse; width: 100%; margin: 8px 0;
        font-variant-numeric: tabular-nums; }
th, td { border: 1px solid #d0d0d0; padding: 4px 6px; text-align: left; vertical-align: top; }
th { background: #f3f3f3; }
.pass { color: #0a6b2b; font-weight: 600; } .fail { color: #a11d1d; font-weight: 600; }
.muted { color: #666; } code { font-size: 12px; }
.final { margin-top: 32px; font-weight: 700; font-size: 15px; }
@media print { body { margin: 0; } h2 { break-after: avoid; } table { break-inside: auto; } }
"""


def _fmt(value: Any) -> str:
    if value is None:
        return "&mdash;"
    if isinstance(value, bool):
        return "yes" if value else "no"
    if isinstance(value, float):
        return f"{value:.4f}"
    if isinstance(value, (list, tuple)):
        return escape(", ".join(str(v) for v in value))
    return escape(str(value))


def _table(headers: Sequence[str], rows: Iterable[Sequence[str]]) -> str:
    head = "".join(f"<th>{escape(h)}</th>" for h in headers)
    body = "".join("<tr>" + "".join(f"<td>{cell}</td>" for cell in row) + "</tr>" for row in rows)
    return f"<table><thead><tr>{head}</tr></thead><tbody>{body}</tbody></table>"


def _verdict(passed: bool) -> str:
    return '<span class="pass">PASS</span>' if passed else '<span class="fail">FAIL</span>'


def _file(record: Mapping[str, Any]) -> str:
    return f"{record['path']} (sha256 {record['sha256'][:16]}...)"


def _kv(pairs: Mapping[str, Any]) -> str:
    return _table(["field", "value"], ([escape(k), _fmt(v)] for k, v in pairs.items()))


def _target(results: Mapping[str, Any]) -> Mapping[str, Any]:
    """The target record; platform runs before Prompt 6 stored only the slug."""
    if "target" in results:
        return dict(results["target"])
    slug = results.get("platform", {}).get("target", "unknown")
    return {"client_id": slug, "join_round": "not recorded", "train_samples": "not recorded"}


def render_report(results: Mapping[str, Any]) -> str:
    """Render the HTML report of an ``unlearning_orchestrator`` results record."""
    ladder = results["ladder"]
    target = _target(results)
    canary = results.get("canary") or {}
    inputs = results["unlearning_inputs"]
    git = results["git"]
    parts = [
        "<!DOCTYPE html><html lang='en'><head><meta charset='utf-8'>",
        f"<title>FedErase report {escape(results['run_id'])}</title>",
        f"<style>{_STYLE}</style></head><body>",
        "<h1>FedErase unlearning report</h1>",
        f"<p class='muted'>{escape(results['labeling_note'])}</p>",
        "<h2>Run</h2>",
        _kv(
            {
                "run id": results["run_id"],
                "status": results["status"],
                "started": results["started_at"],
                "finished": results.get("finished_at"),
                "seed": results["seed"],
                "config hash": results["config_hash"],
                "git commit": f"{git['commit']}{' (dirty)' if git['dirty'] else ''}",
                "policy file": _file(inputs["policy_file"]),
                "resources file": _file(inputs["resources_file"]),
                "urgency": inputs["urgency"],
            }
        ),
        "<h2>Request</h2>",
        _kv(
            {
                "target hospital": target["client_id"],
                "joined at round": target["join_round"],
                "target train samples": target["train_samples"],
                "canaries": (
                    f"ON (evaluation technique): {canary['count']} samples, "
                    f"label {canary['label']} ({canary['label_name']})"
                    if canary.get("enabled")
                    else "off"
                ),
            }
        ),
        "<h2>Outcome</h2>",
    ]
    if ladder["outcome"] == "promoted":
        promoted = ladder["versions"][ladder["promoted_version"]]
        parts.append(
            f"<p>Version <b>v{promoted['version']}</b> ({escape(promoted['strategy'])}) passed "
            "verification and is now <b>active</b>; the original version is superseded.</p>"
        )
    else:
        parts.append(
            "<p class='fail'>No attempt passed verification. Nothing was promoted; the original "
            "model (which still contains the target's influence) remains active.</p>"
        )
    parts.append(
        _kv(
            {
                "original distance to reference": ladder["original_distance_to_reference"],
                **{f"total {k}": v for k, v in ladder["total_cost"].items()},
            }
        )
    )
    parts.append("<h2>Ladder attempts</h2>")
    for attempt in ladder["attempts"]:
        decision, verification, cost = attempt["decision"], attempt["verification"], attempt["cost"]
        parts.append(
            f"<h3>Attempt {attempt['attempt']}: {escape(str(attempt['strategy']))} "
            f"(v{attempt['version']}) {_verdict(verification['passed'])}</h3>"
        )
        parts.append(
            _kv(
                {
                    "reason codes": decision["reason_codes"],
                    "repair rounds (max)": decision["repair_rounds"],
                    "compressed updates": decision["compress"],
                    "wall seconds": cost["wall_seconds"],
                    "rounds run": cost["rounds"],
                    "bytes communicated": cost["bytes_communicated"],
                    "storage bytes read": cost["storage_bytes"],
                    "simulated network seconds": attempt["simulated_network_seconds"],
                }
            )
        )
        parts.append(
            _table(
                ["check", "value", "threshold", "rule", "result"],
                (
                    [
                        escape(c["name"]),
                        _fmt(c["value"]),
                        _fmt(c["threshold"]),
                        escape(c["rule"]),
                        _verdict(c["passed"]),
                    ]
                    for c in verification["checks"]
                ),
            )
        )
    metric_rows = [
        ("original", ladder["original"]),
        ("retrain reference", ladder["reference"]),
        *(
            (f"v{a['version']} {a['strategy']}", a["verification"]["metrics"])
            for a in ladder["attempts"]
        ),
    ]
    parts.append("<h2>Metrics</h2>")
    parts.append(
        _table(
            ["model", "test acc", "test loss", "target acc", "canary success"],
            (
                [
                    escape(name),
                    _fmt(m["test_accuracy"]),
                    _fmt(m["test_loss"]),
                    _fmt(m["target_accuracy"]),
                    _fmt(m["canary_success"]),
                ]
                for name, m in metric_rows
            ),
        )
    )
    parts.append("<h2>Model versions</h2>")
    parts.append(
        _table(
            ["version", "strategy", "parent", "status", "state sha256", "checkpoint"],
            (
                [
                    f"v{v['version']}",
                    escape(v["strategy"]),
                    _fmt(v["parent"]),
                    escape(v["status"]),
                    f"<code>{escape(v['state_sha256'][:16])}...</code>",
                    f"<code>{escape(v['checkpoint'])}</code>",
                ]
                for v in ladder["versions"]
            ),
        )
    )
    parts.append("<h2>Events</h2>")
    parts.append(
        _table(
            ["#", "type", "time (UTC)", "payload (summary)"],
            (
                [str(e["seq"]), escape(e["type"]), escape(e["ts"]), escape(_summary(e["payload"]))]
                for e in results["events"]
            ),
        )
    )
    parts.append(
        "<p class='muted'>Policy thresholds are configurable heuristics, not proven optimal; "
        "resource profiles are simulated. Verification uses the target's data only as an "
        "evaluation harness; the unlearning methods never read it.</p>"
    )
    parts.append(f"<p class='final'>{_NOT_PROVEN}</p></body></html>")
    return "\n".join(parts)


def _summary(payload: Mapping[str, Any], limit: int = 160) -> str:
    keep = {
        k: v
        for k, v in payload.items()
        if not isinstance(v, (dict, list)) or k in ("reason_codes", "failed")
    }
    text = ", ".join(f"{k}={_plain(v)}" for k, v in keep.items())
    return text if len(text) <= limit else text[: limit - 3] + "..."


def _plain(value: Any) -> str:
    if isinstance(value, float):
        return f"{value:.4f}"
    if isinstance(value, list):
        return "[" + ", ".join(str(v) for v in value) + "]"
    return str(value)
