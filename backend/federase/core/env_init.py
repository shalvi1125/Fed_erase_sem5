"""Create ``.env`` from ``.env.example`` with freshly generated secrets.

Usage (from anywhere inside the repository)::

    python -m federase.core.env_init            # refuses to overwrite an existing .env
    python -m federase.core.env_init --force    # regenerate (rotates the secrets)
    python -m federase.core.env_init --add-missing  # append secrets an older .env lacks

Secrets are random, URL-safe tokens and are never printed. The file is written
as UTF-8 without a BOM and with LF line endings, which both Docker Compose and
python-dotenv parse identically on Windows and POSIX.
"""

import argparse
import base64
import re
import secrets
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Final

from federase.core.config import discover_project_root

__all__ = ["GENERATED_SECRETS", "main", "missing_secrets", "render_env"]

GENERATED_SECRETS: Final[dict[str, Callable[[], str]]] = {
    "POSTGRES_PASSWORD": lambda: secrets.token_urlsafe(32),
    "REDIS_PASSWORD": lambda: secrets.token_urlsafe(32),
    "FEDERASE_JWT_SECRET": lambda: secrets.token_urlsafe(48),
    "FEDERASE_MFA_ENCRYPTION_KEY": lambda: base64.urlsafe_b64encode(secrets.token_bytes(32)).decode(
        "ascii"
    ),
}
_EMPTY_SECRET_LINE: Final = re.compile(
    rf"^(?P<name>{'|'.join(GENERATED_SECRETS)})=[ \t]*$", re.MULTILINE
)


def render_env(template: str) -> str:
    """Fill each empty ``NAME=`` line of :data:`GENERATED_SECRETS` with a new token.

    Args:
        template: Contents of ``.env.example``.

    Returns:
        The template with every generated secret filled in.

    Raises:
        ValueError: If the template lacks an empty line for one of the secrets.
    """
    found = {match.group("name") for match in _EMPTY_SECRET_LINE.finditer(template)}
    missing = sorted(set(GENERATED_SECRETS) - found)
    if missing:
        raise ValueError(f"template has no empty line for: {', '.join(missing)}")
    return _EMPTY_SECRET_LINE.sub(
        lambda match: f"{match.group('name')}={GENERATED_SECRETS[match.group('name')]()}", template
    )


def missing_secrets(env_text: str) -> list[str]:
    """Generated secrets that ``env_text`` (an existing .env) has no non-empty value for."""
    present = {
        line.split("=", 1)[0].strip()
        for line in env_text.splitlines()
        if "=" in line and not line.lstrip().startswith("#") and line.split("=", 1)[1].strip()
    }
    return [name for name in GENERATED_SECRETS if name not in present]


def main(argv: list[str] | None = None) -> int:
    """Command-line entry point; returns the process exit code."""
    parser = argparse.ArgumentParser(
        prog="python -m federase.core.env_init",
        description="Create .env from .env.example with generated secrets.",
    )
    parser.add_argument("--root", type=Path, help="project root (default: auto-detected)")
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--force", action="store_true", help="overwrite an existing .env")
    mode.add_argument(
        "--add-missing",
        action="store_true",
        help="append generated values for secrets an existing .env lacks (rotates nothing)",
    )
    args = parser.parse_args(argv)
    root: Path = args.root if args.root is not None else discover_project_root()
    template_path, target = root / ".env.example", root / ".env"
    if args.add_missing:
        if not target.exists():
            print(f"{target} does not exist; run without --add-missing", file=sys.stderr)
            return 1
        text = target.read_text(encoding="utf-8")
        missing = missing_secrets(text)
        if missing:
            lines = [f"{name}={GENERATED_SECRETS[name]()}" for name in missing]
            block = "\n".join(["", "# Added by env_init --add-missing", *lines, ""])
            target.write_text(text.rstrip("\n") + "\n" + block, encoding="utf-8", newline="\n")
        print(f"added {', '.join(missing) or 'nothing'} to {target}")
        return 0
    if target.exists() and not args.force:
        print(f"{target} already exists; pass --force to overwrite it", file=sys.stderr)
        return 1
    rendered = render_env(template_path.read_text(encoding="utf-8"))
    target.write_text(rendered, encoding="utf-8", newline="\n")
    target.chmod(0o600)
    print(f"wrote {target} with generated {', '.join(GENERATED_SECRETS)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
