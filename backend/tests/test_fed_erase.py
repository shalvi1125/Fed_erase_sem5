"""FedErase, the policy and the escalation ladder on a toy federation.

Key properties: calibration beats naive subtraction, the original model and its
artefacts are never modified, a forced failure walks every rung, nothing is
promoted when the last rung fails, and no method touches the target's data.
"""

from dataclasses import replace
from pathlib import Path

import pytest
from ml_helpers import (
    CPU,
    NORMALIZATION,
    TRAINING,
    founded,
    learnable_split,
    tiny_model,
    with_tripwire,
)

from federase.core.config import load_experiment_config
from federase.ml.contribution.tracker import ContributionTracker, FileContributionRepository
from federase.ml.datasets.medmnist_loader import Split, sha256_file
from federase.ml.events import ListEventEmitter
from federase.ml.federated.fedavg import FedAvgSetup, SimulatedClient, run_fedavg
from federase.ml.resources.policy import (
    PolicyThresholds,
    Reason,
    RepairRoundsByUrgency,
    decide,
)
from federase.ml.resources.simulator import (
    FederationConditions,
    ResourceProfile,
    ResourceProfiles,
    load_resource_profiles,
)
from federase.ml.training.checkpoint import load_checkpoint, state_dict_sha256
from federase.ml.training.evaluator import evaluate
from federase.ml.unlearning.baselines import retrain_without
from federase.ml.unlearning.fed_erase import (
    FedEraseSettings,
    accumulated_delta,
    apply_scales,
    calibrate,
)
from federase.ml.unlearning.metrics import evaluation_harness
from federase.ml.unlearning.orchestrator import (
    FedErasePolicyFile,
    LadderResult,
    UnlearningContext,
    load_policy_file,
    run_ladder,
)
from federase.ml.unlearning.repair import RepairSettings
from federase.ml.unlearning.verification import VerificationThresholds

REPO_ROOT = Path(__file__).resolve().parents[2]
TARGET = "hospital_c"
REMAINING_MIX = (0.45, 0.45, 0.10)
TARGET_MIX = (0.10, 0.10, 0.80)  # the target's class mix differs from everyone else's
ROUNDS = 5

THRESHOLDS = PolicyThresholds(
    repair_rounds=RepairRoundsByUrgency(low=3, normal=2, high=1),
    extra_repair_rounds=2,
    constrained_max_repair_rounds=1,
    min_compute=0.5,
    min_memory_gb=1.0,
    min_battery=0.2,
    max_latency_ms=500.0,
    min_reliability=0.5,
    min_bandwidth_mbps=10.0,
)
LENIENT = VerificationThresholds(
    max_utility_drop=1.0, max_forgetting_gap=1.0, max_canary_gap=1.0, max_distance_ratio=100.0
)
# Only the utility check can fail (it always does): the ladder must walk every rung.
IMPOSSIBLE = LENIENT.model_copy(update={"max_utility_drop": -1.0})


def policy(verification: VerificationThresholds) -> FedErasePolicyFile:
    return FedErasePolicyFile(
        policy=THRESHOLDS,
        fed_erase=FedEraseSettings(
            scale_grid=(1.0, 0.75, 0.5, 0.25, 0.0), max_val_accuracy_drop=0.05
        ),
        repair=RepairSettings(recovery_fraction=0.98),
        verification=verification,
    )


def profile(bandwidth: float) -> ResourceProfile:
    return ResourceProfile(
        compute=1.0, memory_gb=8.0, bandwidth_mbps=bandwidth, latency_ms=20.0, reliability=0.99
    )


# hospital_b's uplink is below min_bandwidth_mbps, so repair uploads are compressed.
PROFILES = ResourceProfiles(
    hospitals={"hospital_a": profile(100.0), "hospital_b": profile(5.0), TARGET: profile(50.0)}
)


def toy_setup() -> FedAvgSetup:
    clients = (
        SimulatedClient("hospital_a", learnable_split(40, 1, REMAINING_MIX)),
        SimulatedClient("hospital_b", learnable_split(40, 2, REMAINING_MIX)),
        SimulatedClient(TARGET, learnable_split(200, 3, TARGET_MIX)),
    )
    return founded(
        FedAvgSetup(
            clients=clients,
            rounds=ROUNDS,
            training=TRAINING.model_copy(update={"learning_rate": 2e-2}),
            normalization=NORMALIZATION,
            device=CPU,
            augment=False,
            seed=5,
            val=learnable_split(30, 9, REMAINING_MIX),
            num_classes=3,
            join_rounds={TARGET: 2},
        )
    )


def train(root: Path) -> tuple[FedAvgSetup, FileContributionRepository]:
    setup = toy_setup()
    repository = FileContributionRepository(root / "contributions")
    run_fedavg(
        tiny_model(),
        setup,
        checkpoint_dir=root / "ckpt",
        tracker=ContributionTracker(repository, run_id="toy", relative_to=root),
        validate=False,
    )
    return setup, repository


def accuracy(state: dict, split: Split, setup: FedAvgSetup) -> float:  # type: ignore[type-arg]
    model = tiny_model()
    model.load_state_dict(state)
    return evaluate(
        model, split, num_classes=3, normalization=setup.normalization, device=CPU
    ).accuracy


def test_calibration_beats_naive_subtraction(tmp_path: Path) -> None:
    setup, repository = train(tmp_path)
    final = load_checkpoint(tmp_path / "ckpt" / f"round_{ROUNDS:03d}.json").state_dict
    delta, _ = accumulated_delta(repository, TARGET)
    validation = learnable_split(80, 10, REMAINING_MIX)  # remaining hospitals' validation only
    held_out = learnable_split(400, 11, REMAINING_MIX)
    emitter = ListEventEmitter()

    calibration = calibrate(
        final,
        delta,
        settings=FedEraseSettings(
            scale_grid=(1.0, 0.75, 0.5, 0.25, 0.0), max_val_accuracy_drop=0.05
        ),
        score=lambda state: accuracy(dict(state), validation, setup),
        emitter=emitter,
    )
    naive = apply_scales(final, delta, dict.fromkeys(calibration.scales, 1.0))

    calibrated_acc = accuracy(calibration.state, held_out, setup)
    naive_acc = accuracy(naive, held_out, setup)
    assert calibrated_acc > naive_acc + 0.2  # measured on data the line search never saw
    assert calibration.val_accuracy_calibrated >= calibration.val_accuracy_floor
    assert sum(calibration.scales.values()) > len(calibration.scales) / 2  # still removes a lot
    assert [e.payload["layer"] for e in emitter.of_type("unlearn.step")] == list(calibration.scales)


def artefacts(root: Path) -> dict[str, str]:
    """SHA-256 of every file the original training wrote (checkpoints and deltas)."""
    return {
        p.relative_to(root).as_posix(): sha256_file(p)
        for d in ("ckpt", "contributions")
        for p in sorted((root / d).rglob("*"))
        if p.is_file()
    }


def ladder(
    root: Path, verification: VerificationThresholds
) -> tuple[LadderResult, ListEventEmitter]:
    """Run the ladder on the trained toy federation in ``root`` (see :func:`train`)."""
    setup = toy_setup()
    guarded = with_tripwire(setup, TARGET)  # any use of the target's data fails the test
    target_data = next(c for c in setup.clients if c.client_id == TARGET)._data
    reference = retrain_without(
        TARGET,
        guarded,
        initial_checkpoint=root / "ckpt" / "round_000.json",
        model_factory=tiny_model,
    )
    emitter = ListEventEmitter()
    result = run_ladder(
        UnlearningContext(
            target=TARGET,
            setup=guarded,
            checkpoint_dir=root / "ckpt",
            repository=FileContributionRepository(root / "contributions"),
            model_factory=tiny_model,
            validation=learnable_split(80, 10, REMAINING_MIX),
            run_id="toy",
        ),
        reference=reference,
        evaluator=evaluation_harness(  # the evaluation harness, not the method, reads target data
            target=target_data,
            test=learnable_split(200, 12, (1 / 3, 1 / 3, 1 / 3)),
            num_classes=3,
            canary_label=None,
            device=CPU,
        ),
        policy=policy(verification),
        profiles=PROFILES,
        urgency="normal",
        emitter=emitter,
        versions_dir=root / "versions",
        relative_to=root,
    )
    return result, emitter


def test_passing_rung_is_promoted_and_original_is_untouched(tmp_path: Path) -> None:
    train(tmp_path)
    final = tmp_path / "ckpt" / f"round_{ROUNDS:03d}.json"
    original_sha = state_dict_sha256(load_checkpoint(final).state_dict)
    before = artefacts(tmp_path)

    result, emitter = ladder(tmp_path, LENIENT)

    assert [a.decision.strategy for a in result.attempts] == ["fed_erase"]
    assert result.promoted == 1
    assert [(v.version, v.strategy, v.status) for v in result.versions] == [
        (0, "original", "superseded"),
        (1, "fed_erase", "active"),
    ]
    assert result.versions[0].state_sha256 == original_sha
    assert result.versions[1].state_sha256 != original_sha
    # The original's checkpoints and stored deltas are byte-for-byte what training wrote.
    assert artefacts(tmp_path) == before
    assert state_dict_sha256(load_checkpoint(final).state_dict) == original_sha
    # Low bandwidth at hospital_b: compressed repair uploads (half the upload bytes).
    attempt = result.attempts[0]
    assert attempt.decision.compress
    assert Reason.LOW_BANDWIDTH_COMPRESS in attempt.decision.reason_codes
    per_model = sum(v.numel() * v.element_size() for v in tiny_model().state_dict().values())
    rounds_run = attempt.details["repair"]["rounds_run"]
    assert attempt.cost.bytes_communicated == rounds_run * 2 * (per_model + per_model // 2)
    types = [e.type for e in emitter.events]
    assert types[:3] == ["verify.baseline", "policy.decided", "unlearn.influence_loaded"]
    assert types[-2:] == ["model.version_created", "verify.metrics"]
    steps = emitter.of_type("unlearn.step")
    assert steps
    assert all(step.payload["distance_ratio"] is not None for step in steps)
    loaded = emitter.of_type("unlearn.influence_loaded")[0].payload
    assert [g["name"] for g in loaded["layer_groups"]] == [s.payload["layer"] for s in steps]
    # The live distance after the attempt's last update is the ratio verification reports.
    last = [e for e in emitter.events if e.type in ("unlearn.step", "repair.round")][-1]
    verified = emitter.of_type("verify.metrics")[-1].payload["distance_ratio"]
    assert last.payload["distance_ratio"] == pytest.approx(verified, rel=1e-9)
    baseline = emitter.of_type("verify.baseline")[0].payload
    assert baseline["original_distance"] > 0
    assert set(baseline["thresholds"]) >= {"max_utility_drop", "max_distance_ratio"}


def test_forced_failure_walks_the_ladder_and_promotes_nothing(tmp_path: Path) -> None:
    train(tmp_path)
    before = artefacts(tmp_path)

    result, emitter = ladder(tmp_path, IMPOSSIBLE)

    assert [a.decision.strategy for a in result.attempts] == [
        "fed_erase",
        "extra_repair",
        "rollback",
        "retrain",
    ]
    assert all(a.verification.failed == ("utility",) for a in result.attempts)
    assert result.promoted is None
    assert result.final_decision is not None
    assert result.final_decision.strategy is None
    assert Reason.LADDER_EXHAUSTED in result.final_decision.reason_codes
    assert [v.status for v in result.versions] == ["active", *["rejected"] * 4]
    assert result.versions[2].parent == 1  # extra repair continues the FedErase model
    assert result.to_dict()["outcome"] == "not_promoted"
    escalations = [
        (e.payload["from"], e.payload["to"]) for e in emitter.of_type("escalation.triggered")
    ]
    assert escalations == [
        ("fed_erase", "extra_repair"),
        ("extra_repair", "rollback"),
        ("rollback", "retrain"),
        ("retrain", None),
    ]
    assert len(emitter.of_type("model.version_created")) == 4
    rollback_rounds = [e.payload for e in emitter.of_type("rollback.round")]
    assert rollback_rounds, "rollback reports its rounds"
    first = rollback_rounds[0]["rollback_round"] + 1
    assert [r["round"] for r in rollback_rounds] == list(range(first, first + len(rollback_rounds)))
    assert rollback_rounds[-1]["round"] == rollback_rounds[-1]["last_round"]
    assert result.attempts[3].details["reused_verification_reference"] is True
    assert artefacts(tmp_path) == before  # no rung modified the original artefacts


GOOD = FederationConditions(
    clients=("hospital_a", "hospital_b"),
    compute=1.0,
    memory_gb=16.0,
    bandwidth_mbps=100.0,
    latency_ms=10.0,
    reliability=0.99,
    battery=None,
)


def test_policy_decisions_carry_reason_codes() -> None:
    first = decide(GOOD, "high", THRESHOLDS, rollback_available=True)
    assert (first.strategy, first.repair_rounds, first.compress) == ("fed_erase", 1, False)
    assert first.reason_codes == (Reason.FIRST_RUNG, Reason.URGENCY_HIGH)

    weak = replace(GOOD, compute=0.1, battery=0.1, bandwidth_mbps=2.0)
    constrained = decide(weak, "low", THRESHOLDS, rollback_available=True)
    assert (constrained.repair_rounds, constrained.compress) == (1, True)
    for reason in (Reason.LOW_COMPUTE, Reason.LOW_BATTERY, Reason.REPAIR_ROUNDS_CAPPED):
        assert reason in constrained.reason_codes

    def after(attempted: list, failed: list, rollback: bool = True) -> tuple:  # type: ignore[type-arg]
        d = decide(GOOD, "normal", THRESHOLDS, attempted=attempted, last_failed=failed,
                   rollback_available=rollback)  # fmt: skip
        return d.strategy, d.repair_rounds, d.reason_codes

    assert after(["fed_erase"], ["utility"])[:2] == ("extra_repair", 2)
    strategy, rounds, reasons = after(["fed_erase"], ["distance"])
    assert (strategy, rounds) == ("rollback", 0)
    assert Reason.DISTANCE_SKIPS_REPAIR in reasons
    assert after(["fed_erase", "extra_repair"], ["forgetting"], rollback=False)[0] == "retrain"
    assert after(["fed_erase", "extra_repair", "rollback", "retrain"], ["utility"])[0] is None
    with pytest.raises(ValueError, match="ladder order"):
        decide(GOOD, "normal", THRESHOLDS, attempted=["rollback", "fed_erase"], last_failed=[],
               rollback_available=True)  # fmt: skip


def test_shipped_configs_validate() -> None:
    configs = sorted((REPO_ROOT / "experiments" / "configs").glob("*.yaml"))
    assert configs
    for path in configs:
        unlearning = load_experiment_config(path).unlearning
        if unlearning is not None and unlearning.policy_file is not None:
            assert unlearning.resources_file is not None
            load_policy_file(REPO_ROOT / unlearning.policy_file)
            profiles = load_resource_profiles(REPO_ROOT / unlearning.resources_file)
            assert unlearning.target_client in profiles.hospitals
