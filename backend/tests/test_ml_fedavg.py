"""FedAvg: weighting on hand-computed values, the tracker hook, join rounds, determinism,
client isolation."""

from dataclasses import replace
from pathlib import Path

import pytest
import torch
from ml_helpers import ALL, make_setup, states_equal, tiny_model

from federase.ml.federated.fedavg import (
    ClientUpdate,
    FedAvgSetup,
    RoundResult,
    RoundSummary,
    fedavg_aggregate,
    run_fedavg,
)
from federase.ml.training.checkpoint import load_checkpoint


def test_fedavg_weights_clients_by_sample_count() -> None:
    a = {"w": torch.tensor([0.0, 4.0]), "b": torch.tensor([[1.0]]), "steps": torch.tensor(3)}
    b = {"w": torch.tensor([4.0, 8.0]), "b": torch.tensor([[5.0]]), "steps": torch.tensor(3)}

    merged = fedavg_aggregate([a, b], [1, 3])

    # w = (1*[0, 4] + 3*[4, 8]) / 4 = [3, 7];  b = (1*1 + 3*5) / 4 = 4
    assert torch.equal(merged["w"], torch.tensor([3.0, 7.0]))
    assert torch.equal(merged["b"], torch.tensor([[4.0]]))
    assert torch.equal(merged["steps"], torch.tensor(3))  # non-float entries pass through


def test_fedavg_three_clients_hand_computed() -> None:
    states = [{"w": torch.tensor([1.0])}, {"w": torch.tensor([2.0])}, {"w": torch.tensor([10.0])}]
    # (100*1 + 200*2 + 700*10) / 1000 = 7.5; an unweighted mean would be 4.333...
    assert torch.equal(fedavg_aggregate(states, [100, 200, 700])["w"], torch.tensor([7.5]))


@pytest.mark.parametrize(
    ("states", "counts", "message"),
    [
        ([{"w": torch.ones(2)}], [0], "positive"),
        ([{"w": torch.ones(2)}, {"v": torch.ones(2)}], [1, 1], "same keys"),
        ([{"n": torch.tensor(1)}, {"n": torch.tensor(2)}], [1, 1], "differs"),
    ],
)
def test_fedavg_rejects_inconsistent_input(
    states: list[dict[str, torch.Tensor]], counts: list[int], message: str
) -> None:
    with pytest.raises(ValueError, match=message):
        fedavg_aggregate(states, counts)


class Recorder:
    """An UpdateTracker that keeps everything it is given."""

    def __init__(self) -> None:
        self.updates: list[ClientUpdate] = []
        self.summaries: list[RoundSummary] = []

    def on_client_update(self, update: ClientUpdate) -> None:
        self.updates.append(update)

    def on_round_end(self, summary: RoundSummary) -> None:
        self.summaries.append(summary)


def simulate(
    setup: FedAvgSetup, *, tracker: Recorder | None = None, checkpoint_dir: Path | None = None
) -> tuple[torch.nn.Module, list[RoundResult]]:
    model = tiny_model()
    return model, run_fedavg(model, setup, tracker=tracker, checkpoint_dir=checkpoint_dir)


def test_run_is_deterministic_and_tracker_sees_every_update(tmp_path: Path) -> None:
    recorder = Recorder()
    model, results = simulate(make_setup(), tracker=recorder, checkpoint_dir=tmp_path)
    again, _ = simulate(make_setup())

    assert states_equal(model.state_dict(), again.state_dict())
    assert [(u.round_index, u.client_id) for u in recorder.updates] == [
        (r, c) for r in (1, 2) for c in ALL
    ]
    assert [u.num_samples for u in recorder.updates[:3]] == [30, 30, 30]
    # The global model is exactly the sample-weighted mean of the tracked round-2 weights.
    last = recorder.updates[3:]
    expected = fedavg_aggregate([u.weights for u in last], [u.num_samples for u in last])
    assert states_equal(model.state_dict(), expected)
    # The round-end summary carries the weights and both global states and checkpoints.
    summary = recorder.summaries[-1]
    assert summary.weights == pytest.approx(dict.fromkeys(ALL, 1 / 3))
    assert states_equal(summary.global_after, expected)
    assert summary.checkpoint_before is not None
    assert summary.checkpoint_after is not None
    assert summary.checkpoint_before.metadata_path.name == "round_001.json"
    # Initial and per-round global checkpoints verify and match the model.
    assert [r.round_index for r in results] == [1, 2]
    assert states_equal(
        load_checkpoint(tmp_path / "round_000.json").state_dict, tiny_model().state_dict()
    )
    assert states_equal(load_checkpoint(tmp_path / "round_002.json").state_dict, expected)


def test_late_joiner_trains_only_from_its_join_round() -> None:
    recorder = Recorder()
    simulate(make_setup(rounds=3, join_rounds={"hospital_c": 3}), tracker=recorder)

    by_round = {r: [u.client_id for u in recorder.updates if u.round_index == r] for r in (1, 2, 3)}
    assert by_round == {1: list(ALL[:2]), 2: list(ALL[:2]), 3: list(ALL)}
    assert recorder.summaries[0].weights == {"hospital_a": 0.5, "hospital_b": 0.5}


def test_rounds_before_anyone_joins_are_idle(tmp_path: Path) -> None:
    """Without its only founder, nothing trains until the first remaining client joins."""
    setup = make_setup(("hospital_a", "hospital_c"), rounds=3, join_rounds={"hospital_c": 2})
    remaining = setup.without("hospital_a", renormalize=False)
    recorder = Recorder()
    starts: list[tuple[int, tuple[str, ...]]] = []
    model = tiny_model()
    results = run_fedavg(
        model,
        remaining,
        tracker=recorder,
        checkpoint_dir=tmp_path,
        on_round_start=lambda r, ids: starts.append((r, ids)),
    )

    assert remaining.active_rounds() == 2
    assert starts == [(2, ("hospital_c",)), (3, ("hospital_c",))]
    assert [u.round_index for u in recorder.updates] == [2, 3]
    assert [s.round_index for s in recorder.summaries] == [2, 3]
    assert [(r.round_index, r.clients == ()) for r in results] == [
        (1, True),
        (2, False),
        (3, False),
    ]
    # Round 1 left w_0 as it was; its checkpoint repeats it, so numbering stays aligned.
    initial = tiny_model().state_dict()
    assert states_equal(load_checkpoint(tmp_path / "round_001.json").state_dict, initial)
    assert states_equal(recorder.summaries[0].global_before, initial)
    # The idle round is a true no-op: the same as hospital_c starting alone at round 2.
    alone = tiny_model()
    run_fedavg(alone, replace(remaining, join_rounds={}), start_round=2)
    assert states_equal(model.state_dict(), alone.state_dict())


def test_client_update_depends_only_on_its_own_data() -> None:
    """hospital_a's round-1 update is identical whether or not other hospitals take part."""
    first, alone = Recorder(), Recorder()
    simulate(make_setup(rounds=1), tracker=first)
    simulate(make_setup(("hospital_a",), rounds=1), tracker=alone)

    assert first.updates[0].client_id == alone.updates[0].client_id == "hospital_a"
    assert states_equal(first.updates[0].weights, alone.updates[0].weights)
    assert first.updates[0].update_l2_norm == alone.updates[0].update_l2_norm > 0
