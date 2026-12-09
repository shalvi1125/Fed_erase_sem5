"""Alembic environment: online migrations against the configured PostgreSQL.

A caller may pass an open connection in ``config.attributes["connection"]``
(tests and ``federase.cli migrate`` do); otherwise the URL comes from Settings.
"""

from logging.config import fileConfig

from alembic import context
from sqlalchemy import Connection

from federase.db.engine import create_db_engine
from federase.db.models import Base

config = context.config
if config.config_file_name is not None and not config.attributes.get("connection"):
    fileConfig(config.config_file_name, disable_existing_loggers=False)


def _run(connection: Connection) -> None:
    context.configure(
        connection=connection,
        target_metadata=Base.metadata,
        compare_type=True,
        transaction_per_migration=True,
    )
    with context.begin_transaction():
        context.run_migrations()


def run_migrations_online() -> None:
    """Run every pending migration on the given or configured database."""
    connection = config.attributes.get("connection")
    if isinstance(connection, Connection):
        _run(connection)
        return
    from federase.core.config import load_settings

    engine = create_db_engine(load_settings())
    try:
        with engine.begin() as conn:
            _run(conn)
    finally:
        engine.dispose()


if context.is_offline_mode():
    raise SystemExit("offline (--sql) migrations are not supported; connect to a database")
run_migrations_online()
