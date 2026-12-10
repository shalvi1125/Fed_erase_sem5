"""Starting training from the dashboard: the config list and one training job at a time."""

from pathlib import Path

import pytest
from conftest import SettingsFactory
from fastapi.testclient import TestClient
from platform_helpers import bearer, login, seed_platform
from sqlalchemy import select

from federase.core.config import Settings
from federase.db.models import Job
from federase.db.session import SessionFactory, transaction
from federase.jobs.training import list_training_configs

DEMO = "pathmnist_unlearning_demo.yaml"
REPO_CONFIGS = Path(__file__).resolve().parents[2] / "experiments" / "configs"


def test_list_training_configs_keeps_only_federated_unlearning_configs(
    settings_factory: SettingsFactory, project_root: Path
) -> None:
    configs = project_root / "experiments" / "configs"
    configs.mkdir(parents=True)
    for name in (DEMO, "pathmnist_fedavg_quick.yaml", "pathmnist_centralized_quick.yaml"):
        (configs / name).write_text((REPO_CONFIGS / name).read_text(encoding="utf-8"), "utf-8")
    (configs / "broken.yaml").write_text("kind: [", encoding="utf-8")
    (configs / "notes.txt").write_text("not a config", encoding="utf-8")
    (configs / "policy").mkdir()

    listed = list_training_configs(settings_factory())

    assert [name for name, _ in listed] == [DEMO]
    config = listed[0][1]
    assert config.federation is not None
    assert config.unlearning is not None


@pytest.mark.integration
def test_platform_admin_lists_trainable_configs(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    token = login(api, platform.accounts["platform"])
    response = api.get("/jobs/training/configs", headers=bearer(token))
    assert response.status_code == 200, response.text
    listed = {item["config"]: item for item in response.json()}
    assert set(listed) == {name for name, _ in list_training_configs(platform_settings)}
    assert DEMO in listed
    assert "pathmnist_fedavg_quick.yaml" not in listed  # no unlearning section
    assert "pathmnist_centralized_quick.yaml" not in listed  # not federated
    demo = listed[DEMO]
    assert (demo["dataset"], demo["hospitals"], demo["rounds"]) == ("pathmnist", 3, 8)

    hospital = login(api, platform.accounts["c_admin"])
    assert api.get("/jobs/training/configs", headers=bearer(hospital)).status_code == 403


@pytest.mark.integration
def test_only_one_training_job_is_queued_at_a_time(
    api: TestClient, factory: SessionFactory, platform_settings: Settings
) -> None:
    platform = seed_platform(factory, platform_settings)
    token = login(api, platform.accounts["platform"])

    first = api.post("/jobs/training", json={"config": DEMO}, headers=bearer(token))
    assert first.status_code == 201, first.text
    assert first.json()["params"] == {"config": DEMO, "rounds": 8}  # rounds: progress for all

    second = api.post("/jobs/training", json={"config": DEMO}, headers=bearer(token))
    assert second.status_code == 409
    assert "already queued or running" in second.json()["detail"]
    with transaction(factory) as session:
        queued = session.scalars(
            select(Job).where(Job.type == "fl_training", Job.status == "queued")
        ).all()
    assert len(queued) == 1
