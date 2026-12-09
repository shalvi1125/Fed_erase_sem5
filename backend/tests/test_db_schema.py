"""Prompt 4: the migration matches the models, and the OpenAPI document is stable."""

import json

import pytest
from alembic.autogenerate import compare_metadata
from alembic.migration import MigrationContext
from conftest import REPO_ROOT, SettingsFactory

from federase.cli import openapi_document
from federase.core.config import Settings
from federase.db.engine import create_db_engine
from federase.db.models import Base

OPENAPI_SNAPSHOT = REPO_ROOT / "docs" / "openapi.json"


@pytest.mark.integration
def test_migrations_produce_exactly_the_models(platform_settings: Settings) -> None:
    engine = create_db_engine(platform_settings)
    try:
        with engine.connect() as connection:
            context = MigrationContext.configure(connection, opts={"compare_type": True})
            assert compare_metadata(context, Base.metadata) == []
    finally:
        engine.dispose()


def test_openapi_snapshot_is_current(settings_factory: SettingsFactory) -> None:
    """Regenerate with ``python -m federase.cli export-openapi`` after API changes."""
    document = openapi_document(settings_factory())
    assert OPENAPI_SNAPSHOT.read_text(encoding="utf-8") == document
    spec = json.loads(document)
    operation_ids = [op["operationId"] for path in spec["paths"].values() for op in path.values()]
    assert len(operation_ids) == len(set(operation_ids))
    tags = {tag for path in spec["paths"].values() for op in path.values() for tag in op["tags"]}
    assert tags == {tag["name"] for tag in spec["tags"]}
