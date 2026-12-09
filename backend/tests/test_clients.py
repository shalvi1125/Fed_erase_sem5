"""Database engine and Redis client construction (no network needed)."""

from conftest import SettingsFactory
from redis.asyncio import Redis

from federase.core.redis_client import MAX_RETRIES, create_redis_client
from federase.db.engine import create_db_engine, database_url


def test_database_url_escapes_and_hides_password(settings_factory: SettingsFactory) -> None:
    password = "p@ss:w/rd%?"
    settings = settings_factory(postgres_password=password, postgres_host="db", postgres_port=6543)
    url = database_url(settings)
    assert url.drivername == "postgresql+psycopg"
    assert (url.username, url.host, url.port, url.database) == ("federase", "db", 6543, "federase")
    assert url.password == password
    assert password not in repr(url)
    assert password not in str(url)
    rendered = url.render_as_string(hide_password=False)
    assert "p%40ss%3Aw%2Frd%25%3F" in rendered


def test_engine_is_lazy_and_bounded(settings_factory: SettingsFactory) -> None:
    engine = create_db_engine(settings_factory(health_timeout_seconds=0.5))
    try:
        assert engine.pool.size() == 5  # type: ignore[attr-defined]
        assert engine.pool.checkedout() == 0  # type: ignore[attr-defined]
        assert engine.dialect.name == "postgresql"
        assert engine.hide_parameters is True
        assert "test-only-postgres-password" not in repr(engine)
    finally:
        engine.dispose()


def test_redis_client_uses_settings(settings_factory: SettingsFactory) -> None:
    client = create_redis_client(settings_factory(redis_host="cache", redis_port=6380, redis_db=2))
    kwargs = client.connection_pool.connection_kwargs
    assert isinstance(client, Redis)
    assert (kwargs["host"], kwargs["port"], kwargs["db"]) == ("cache", 6380, 2)
    assert kwargs["password"] == "test-only-redis-password"
    assert kwargs["socket_connect_timeout"] == 2.0
    assert kwargs["retry"].get_retries() == MAX_RETRIES
