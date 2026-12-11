"""Operator CLI: ``python -m federase.cli <command>`` (run from ``backend/``).

Commands:
    migrate                  apply database migrations
    create-platform-admin    create a platform admin (password prompted, or --password-stdin)
    create-hospital          register a hospital (its slug is the federation client id)
    rejoin-hospital          let a hospital whose data was unlearned join new training runs
    verify-audit             recompute the audit hash chain; exit 1 if it is broken
    export-openapi           write the OpenAPI document (default: docs/openapi.json)

There is no public sign-up: everyone else joins through an invitation link.
"""

import argparse
import getpass
import json
import sys
from collections.abc import Sequence
from pathlib import Path

from sqlalchemy import select

from federase.core.config import Settings, load_settings
from federase.db.accounts import AccountError, create_hospital, create_user
from federase.db.audit import verify_chain
from federase.db.engine import create_db_engine
from federase.db.migrate import upgrade_to_head
from federase.db.models import Hospital
from federase.db.session import make_session_factory, transaction
from federase.jobs.membership import MembershipError, rejoin

__all__ = ["main", "openapi_document"]


def openapi_document(settings: Settings) -> str:
    """The API's OpenAPI document as stable, pretty-printed JSON."""
    from federase.api.app import create_app  # keeps DB-only commands light

    return json.dumps(create_app(settings).openapi(), indent=2, ensure_ascii=False) + "\n"


def _read_password(from_stdin: bool) -> str:
    if from_stdin:
        return sys.stdin.readline().rstrip("\r\n")
    first = getpass.getpass("Password: ")
    if getpass.getpass("Repeat password: ") != first:
        raise AccountError("passwords do not match")
    return first


def _parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="python -m federase.cli", description=__doc__.split("\n")[0]
    )
    commands = parser.add_subparsers(dest="command", required=True)
    commands.add_parser("migrate", help="apply database migrations")
    admin = commands.add_parser("create-platform-admin", help="create a platform admin")
    admin.add_argument("--email", required=True)
    admin.add_argument(
        "--password-stdin", action="store_true", help="read the password from stdin (one line)"
    )
    hospital = commands.add_parser("create-hospital", help="register a hospital")
    hospital.add_argument("--slug", required=True, help="federation client id, e.g. hospital_a")
    hospital.add_argument("--name", required=True)
    rejoin = commands.add_parser("rejoin-hospital", help="let an unlearned hospital train again")
    rejoin.add_argument("--slug", required=True, help="e.g. hospital_b")
    commands.add_parser("verify-audit", help="verify the audit hash chain")
    export = commands.add_parser("export-openapi", help="write the OpenAPI document")
    export.add_argument("--output", type=Path, default=None)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    """Run one command; returns the process exit code."""
    args = _parser().parse_args(argv)
    settings = load_settings()
    if args.command == "export-openapi":
        output = args.output or settings.project_root / "docs" / "openapi.json"
        output.write_text(openapi_document(settings), encoding="utf-8", newline="\n")
        print(f"wrote {output}")
        return 0
    engine = create_db_engine(settings)
    try:
        if args.command == "migrate":
            upgrade_to_head(engine)
            print("database is at the latest migration")
            return 0
        factory = make_session_factory(engine)
        if args.command == "verify-audit":
            with factory() as session:
                result = verify_chain(session)
            print(json.dumps(result.to_dict(), indent=2))
            return 0 if result.ok else 1
        try:
            with transaction(factory) as session:
                if args.command == "create-platform-admin":
                    password = _read_password(args.password_stdin)
                    user = create_user(
                        session,
                        email=args.email,
                        password=password,
                        role="platform_admin",
                        hospital_id=None,
                        via="cli",
                    )
                    print(
                        f"created platform admin {user.email} ({user.id}); enrol MFA at first login"
                    )
                elif args.command == "rejoin-hospital":
                    row = session.scalar(select(Hospital).where(Hospital.slug == args.slug))
                    if row is None:
                        raise AccountError(f"no hospital with slug {args.slug}")
                    rejoin(session, None, row.id)
                    print(f"{row.slug} takes part in the next training run again")
                else:
                    created = create_hospital(session, slug=args.slug, name=args.name)
                    print(f"created hospital {created.slug} ({created.id})")
        except MembershipError as exc:
            print(f"error: {exc.message}", file=sys.stderr)
            return 2
        except AccountError as exc:
            print(f"error: {exc}", file=sys.stderr)
            return 2
        return 0
    finally:
        engine.dispose()


if __name__ == "__main__":
    raise SystemExit(main())
