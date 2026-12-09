"""env_init: generates .env from .env.example with random secrets."""

import re
from pathlib import Path

import pytest
from conftest import REPO_ROOT

from federase.core.config import Settings
from federase.core.env_init import GENERATED_SECRETS, main, render_env

TEMPLATE = (REPO_ROOT / ".env.example").read_text(encoding="utf-8")


def secret_values(text: str) -> dict[str, str]:
    return {
        name: re.search(rf"^{name}=(.*)$", text, re.MULTILINE).group(1)  # type: ignore[union-attr]
        for name in GENERATED_SECRETS
    }


def test_render_fills_only_the_secret_lines() -> None:
    rendered = render_env(TEMPLATE)
    values = secret_values(rendered)
    assert all(len(value) >= 40 for value in values.values())
    assert len(set(values.values())) == len(values)
    template_lines, rendered_lines = TEMPLATE.splitlines(), rendered.splitlines()
    changed = [new for old, new in zip(template_lines, rendered_lines, strict=True) if old != new]
    assert sorted(line.split("=")[0] for line in changed) == sorted(GENERATED_SECRETS)


def test_render_generates_fresh_secrets_every_time() -> None:
    assert secret_values(render_env(TEMPLATE)) != secret_values(render_env(TEMPLATE))


def test_render_requires_secret_placeholders() -> None:
    with pytest.raises(ValueError, match="REDIS_PASSWORD"):
        render_env("POSTGRES_PASSWORD=\n")


def test_main_writes_valid_env_and_never_prints_secrets(
    clean_env: None, project_root: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    (project_root / ".env.example").write_text(TEMPLATE, encoding="utf-8")

    assert main(["--root", str(project_root)]) == 0

    target = project_root / ".env"
    raw = target.read_bytes()
    assert not raw.startswith(b"\xef\xbb\xbf"), "no UTF-8 BOM"
    assert b"\r\n" not in raw, "LF line endings only"
    output = capsys.readouterr()
    for value in secret_values(raw.decode()).values():
        assert value not in output.out + output.err
    settings = Settings(_env_file=target, project_root=project_root)
    assert len(settings.redis_password.get_secret_value()) >= 40


def test_main_refuses_to_overwrite_without_force(project_root: Path) -> None:
    (project_root / ".env.example").write_text(TEMPLATE, encoding="utf-8")
    (project_root / ".env").write_text("KEEP=me\n", encoding="utf-8")

    assert main(["--root", str(project_root)]) == 1
    assert (project_root / ".env").read_text(encoding="utf-8") == "KEEP=me\n"

    assert main(["--root", str(project_root), "--force"]) == 0
    assert "KEEP=me" not in (project_root / ".env").read_text(encoding="utf-8")
