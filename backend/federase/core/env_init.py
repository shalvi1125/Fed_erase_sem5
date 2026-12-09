"""Create ``.env`` from ``.env.example`` with freshly generated secrets.

Usage (from anywhere inside the repository)::

    python -m federase.core.env_init            # refuses to overwrite an existing .env
    python -m federase.core.env_init --force    # regenerate (rotates the secrets)

Secrets are random, URL-safe tokens and are never printed. The file is written
as UTF-8 without a BOM and with LF line endings, which both Docker Compose and
python-dotenv parse identically on Windows and POSIX.
"""

import argparse
import re
import secrets
import sys
from pathlib import Path
from typing import Final

from federase.core.config import discover_project_root

__all__ = ["GENERATED_SECRETS", "main", "render_env"]

GENERATED_SECRETS: Final = ("POSTGRES_PASSWORD", "REDIS_PASSWORD")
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
        lambda match: f"{match.group('name')}={secrets.token_urlsafe(32)}", template
    )


def main(argv: list[str] | None = None) -> int:
    """Command-line entry point; returns the process exit code."""
    parser = argparse.ArgumentParser(
        prog="python -m federase.core.env_init",
        description="Create .env from .env.example with generated secrets.",
    )
    parser.add_argument("--root", type=Path, help="project root (default: auto-detected)")
    parser.add_argument("--force", action="store_true", help="overwrite an existing .env")
    args = parser.parse_args(argv)

    root: Path = args.root if args.root is not None else discover_project_root()
    template_path, target = root / ".env.example", root / ".env"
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
