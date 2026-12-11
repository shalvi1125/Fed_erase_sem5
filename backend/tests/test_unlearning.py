"""Contribution tracking and the unlearning baselines.

Key properties: the stored deltas reconstruct the final model, retraining never
touches the target's data, rollback restores the exact checkpoint, and no
baseline modifies the original artefacts.
"""

from pathlib import Path

import pytest
import torch
from ml_helpers import ALL, founded, make_setup, states_equal, tiny_model, with_tripwire

from federase.ml.contribution.tracker import (
    ContributionTracker,
    FileContributionRepository,
    reconstruct,
)
from federase.ml.datasets.medmnist_loader import sha256_file
from federase.ml.federated.fedavg import FedAvgSetup, run_fedavg
from federase.ml.training.checkpoint import (
    CheckpointError,
    load_checkpoint,
    read_checkpoint_record,
)
from federase.ml.unlearning.baselines import (
    retrain_without,
    rollback_and_continue,
    subtract_contributions,
)
from federase.ml.unlearning.metrics import parameter_distance

TARGET = "hospital_c"
JOIN = 2
ROUNDS = 3


def train_tracked(root: Path) -> tuple[FedAvgSetup, torch.nn.Module, FileContributionRepository]:
    """The original run: hospital_c joins at round 2; every delta is stored."""
    setup = founded(make_setup(rounds=ROUNDS, join_rounds={TARGET: JOIN}))
    repository = FileContributionRepository(root / "contributions")
    tracker = ContributionTracker(repository, run_id="test-run", relative_to=root)
    model = tiny_model()
    run_fedavg(model, setup, checkpoint_dir=root / "ckpt", tracker=tracker)
    return setup, model, repository


def test_stored_deltas_reconstruct_the_final_checkpoint(tmp_path: Path) -> None:
    _, model, repository = train_tracked(tmp_path)
    records = repository.records()

    assert [(r.round_index, r.client_id) for r in records] == [
        (1, "hospital_a"), (1, "hospital_b"), *[(t, c) for t in (2, 3) for c in ALL]
    ]  # fmt: skip
    for t in range(1, ROUNDS + 1):
        assert sum(r.weight for r in records if r.round_index == t) == pytest.approx(1.0)
    record = records[-1]
    assert record.checkpoint_after is not None
    assert record.delta is not None
    assert record.checkpoint_after.path == "ckpt/round_003.pt"
    assert record.cosine_to_aggregate is not None
    assert -1 <= record.cosine_to_aggregate <= 1

    initial = load_checkpoint(tmp_path / "ckpt" / "round_000.json").state_dict
    final = load_checkpoint(tmp_path / "ckpt" / f"round_{ROUNDS:03d}.json").state_dict
    rebuilt = reconstruct(initial, repository, records)
    assert parameter_distance(final, initial) > 0.1  # training actually moved the model
    for key, value in final.items():
        torch.testing.assert_close(rebuilt[key], value, rtol=0, atol=1e-6)
    assert states_equal(final, model.state_dict())

    # A modified delta file is refused.
    (repository.root / record.delta.path).write_bytes(b"tampered")
    with pytest.raises(CheckpointError, match="SHA-256"):
        repository.load_delta(record)


def test_retrain_and_rollback_never_touch_target_data(tmp_path: Path) -> None:
    setup, _, _ = train_tracked(tmp_path)
    guarded = with_tripwire(setup, TARGET)
    checkpoints = tmp_path / "ckpt"

    retrain = retrain_without(
        TARGET, guarded, initial_checkpoint=checkpoints / "round_000.json", model_factory=tiny_model
    )
    rollback = rollback_and_continue(
        TARGET, guarded, checkpoint_dir=checkpoints, model_factory=tiny_model
    )

    # Retrain equals an independent run of the remaining hospitals from the same w_0.
    reference = tiny_model()
    run_fedavg(reference, founded(make_setup(ALL[:2], rounds=ROUNDS)))
    assert states_equal(retrain.model.state_dict(), reference.state_dict())
    assert retrain.details["clients"] == list(ALL[:2])
    assert retrain.details["normalization_changed"] is False  # the target was not a founder
    # The target joined late and replays are deterministic here, so rollback is exact.
    assert states_equal(rollback.model.state_dict(), retrain.model.state_dict())
    assert retrain.cost.rounds == ROUNDS
    assert rollback.cost.rounds == ROUNDS - (JOIN - 1)
    assert rollback.cost.bytes_communicated < retrain.cost.bytes_communicated


def test_retrain_without_the_only_founder_starts_when_the_next_hospital_joins(
    tmp_path: Path,
) -> None:
    """hospital_b was removed earlier; removing hospital_a (the only founder) leaves
    hospital_c, which joined late. The retrain is the federation as it would have run."""
    setup = founded(make_setup(("hospital_a", TARGET), rounds=ROUNDS, join_rounds={TARGET: JOIN}))
    run_fedavg(tiny_model(), setup, checkpoint_dir=tmp_path / "ckpt")

    retrain = retrain_without(
        "hospital_a",
        with_tripwire(setup, "hospital_a"),
        initial_checkpoint=tmp_path / "ckpt" / "round_000.json",
        model_factory=tiny_model,
    )

    # hospital_c founds the retrain: its own moments set the normalisation ...
    alone = founded(make_setup((TARGET,), rounds=ROUNDS))
    assert retrain.normalization == alone.normalization
    assert retrain.details["normalization_changed"] is True
    assert retrain.details["clients"] == [TARGET]
    # ... and it trains from its join round on, starting from the same w_0.
    reference = tiny_model()
    run_fedavg(reference, alone, start_round=JOIN, validate=False)
    assert states_equal(retrain.model.state_dict(), reference.state_dict())
    assert retrain.cost.rounds == ROUNDS - (JOIN - 1)


def test_rollback_restores_the_exact_checkpoint_and_originals_are_untouched(
    tmp_path: Path,
) -> None:
    setup, model, repository = train_tracked(tmp_path)
    checkpoints = tmp_path / "ckpt"
    files = sorted(p for p in tmp_path.rglob("*") if p.is_file())
    before = {p: sha256_file(p) for p in files}
    original_state = {k: v.clone() for k, v in model.state_dict().items()}

    rollback = rollback_and_continue(
        TARGET, setup, checkpoint_dir=checkpoints, model_factory=tiny_model
    )
    subtraction = subtract_contributions(
        TARGET,
        final_checkpoint=checkpoints / f"round_{ROUNDS:03d}.json",
        repository=repository,
        model_factory=tiny_model,
        normalization=setup.normalization,
    )

    recorded = read_checkpoint_record(checkpoints / f"round_{JOIN - 1:03d}.json")["state_sha256"]
    assert rollback.details["rollback_round"] == JOIN - 1
    assert rollback.details["restored_state_sha256"] == recorded
    assert rollback.details["checkpoint_state_sha256"] == recorded
    # New models; the original model and every stored file are unchanged.
    assert rollback.model is not model
    assert subtraction.model is not model
    assert states_equal(model.state_dict(), original_state)
    assert {p: sha256_file(p) for p in files} == before
    assert subtraction.details["subtracted_rounds"] == [2, 3]
    assert subtraction.cost.rounds == 0
    assert subtraction.cost.bytes_communicated == 0
