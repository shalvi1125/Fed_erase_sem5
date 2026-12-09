"""FedAvg: weighting on hand-computed values, the tracker hook, determinism, client isolation."""

from pathlib import Path

import numpy as np
import pytest
import torch
from ml_helpers import CPU, NORMALIZATION, TRAINING, states_equal, synthetic_split, tiny_model

from federase.ml.datasets.partitioning import iid_partition
from federase.ml.federated.fedavg import (
    ClientUpdate,
    RoundResult,
    SimulatedClient,
    UpdateTracker,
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


def make_clients(
    client_ids: tuple[str, ...] = ("hospital_a", "hospital_b", "hospital_c"),
) -> list[SimulatedClient]:
    split = synthetic_split(90)
    parts = iid_partition(np.arange(90), 3, seed=0)
    return [SimulatedClient(cid, split.subset(parts[cid])) for cid in client_ids]


def simulate(
    clients: list[SimulatedClient],
    rounds: int,
    *,
    tracker: UpdateTracker | None = None,
    checkpoint_dir: Path | None = None,
) -> tuple[torch.nn.Module, list[RoundResult]]:
    model = tiny_model()
    results = run_fedavg(
        model,
        clients,
        rounds=rounds,
        training=TRAINING,
        normalization=NORMALIZATION,
        device=CPU,
        augment=True,
        seed=5,
        val=synthetic_split(30, seed=1),
        num_classes=3,
        checkpoint_dir=checkpoint_dir,
        tracker=tracker,
    )
    return model, results


def test_run_is_deterministic_and_tracker_sees_every_update(tmp_path: Path) -> None:
    seen: list[ClientUpdate] = []
    model, results = simulate(make_clients(), 2, tracker=seen.append, checkpoint_dir=tmp_path)
    again, _ = simulate(make_clients(), 2)

    assert states_equal(model.state_dict(), again.state_dict())
    assert [(u.round_index, u.client_id) for u in seen] == [
        (r, c) for r in (1, 2) for c in ("hospital_a", "hospital_b", "hospital_c")
    ]
    assert [u.num_samples for u in seen[:3]] == [30, 30, 30]
    # The global model is exactly the sample-weighted mean of the tracked round-2 weights.
    last = seen[3:]
    expected = fedavg_aggregate([u.weights for u in last], [u.num_samples for u in last])
    assert states_equal(model.state_dict(), expected)
    # Per-round global checkpoints verify and match the model.
    assert [r.round_index for r in results] == [1, 2]
    assert states_equal(load_checkpoint(tmp_path / "round_002.json").state_dict, expected)


def test_client_update_depends_only_on_its_own_data() -> None:
    """hospital_a's round-1 update is identical whether or not other hospitals take part."""
    first: list[ClientUpdate] = []
    simulate(make_clients(), 1, tracker=first.append)
    alone: list[ClientUpdate] = []
    simulate(make_clients(("hospital_a",)), 1, tracker=alone.append)

    assert first[0].client_id == alone[0].client_id == "hospital_a"
    assert states_equal(first[0].weights, alone[0].weights)
    assert first[0].update_l2_norm == alone[0].update_l2_norm > 0
