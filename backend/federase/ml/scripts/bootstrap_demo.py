r"""Bootstrap a demo platform through the real code paths (no shortcuts, no fake data).

    python -m federase.ml.scripts.bootstrap_demo --admin-email ADMIN \\
        --invite hospital_a=EMAIL --invite hospital_c=EMAIL [--config NAME]

* registers hospitals A, B and C (simulated partitions of the public PathMNIST
  dataset; existing ones are kept),
* creates a one-time invitation for each ``--invite`` (hospital admin) and
  prints the links once (they are stored only as hashes),
* queues a real ``fl_training`` job on ``--config`` (under experiments/configs).

The platform admin must exist already (``python -m federase.cli
create-platform-admin``). The API's job runner picks up the training job.
"""

import argparse
import sys
from collections.abc import Sequence

from sqlalchemy import select

from federase.core.config import load_settings
from federase.db.accounts import AccountError, create_hospital, create_invitation, normalize_email
from federase.db.engine import create_db_engine
from federase.db.models import Hospital, User
from federase.db.session import make_session_factory, transaction
from federase.jobs.queue import SchedulingError, enqueue_training

__all__ = ["DEMO_HOSPITALS", "main"]

DEMO_HOSPITALS = {
    "hospital_a": "Hospital A (simulated PathMNIST partition)",
    "hospital_b": "Hospital B (simulated PathMNIST partition)",
    "hospital_c": "Hospital C (simulated PathMNIST partition)",
}


def _invites(values: Sequence[str]) -> dict[str, str]:
    invites: dict[str, str] = {}
    for value in values:
        slug, sep, email = value.partition("=")
        if not sep or slug not in DEMO_HOSPITALS:
            raise AccountError(f"--invite must be <{'|'.join(DEMO_HOSPITALS)}>=<email>")
        invites[slug] = normalize_email(email)
    return invites


def main(argv: Sequence[str] | None = None) -> int:
    """Create hospitals, invitations and a training job; print what was done."""
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    parser.add_argument("--admin-email", required=True, help="an existing platform admin")
    parser.add_argument("--invite", action="append", default=[], help="hospital_x=email")
    parser.add_argument("--config", default="pathmnist_unlearning_demo.yaml")
    args = parser.parse_args(argv)
    settings = load_settings()
    engine = create_db_engine(settings)
    factory = make_session_factory(engine)
    try:
        invites = _invites(args.invite)
        with transaction(factory) as session:
            admin = session.scalar(
                select(User).where(
                    User.email == normalize_email(args.admin_email),
                    User.role == "platform_admin",
                )
            )
            if admin is None:
                raise AccountError("no platform admin with that email (use federase.cli first)")
            hospitals = {h.slug: h for h in session.scalars(select(Hospital))}
            for slug, name in DEMO_HOSPITALS.items():
                if slug not in hospitals:
                    hospitals[slug] = create_hospital(session, slug=slug, name=name, actor=admin)
                    print(f"hospital {slug}: created ({hospitals[slug].id})")
                else:
                    print(f"hospital {slug}: exists ({hospitals[slug].id})")
            links = {}
            for slug, email in invites.items():
                _, links[slug] = create_invitation(
                    session,
                    settings,
                    email=email,
                    role="hospital_admin",
                    hospital_id=hospitals[slug].id,
                    created_by=admin,
                )
            job = enqueue_training(session, settings, config_name=args.config, actor=admin)
            print(f"training job queued: {job.id} (config {args.config})")
        for slug, link in links.items():
            print(
                f"invitation for {slug} (shown once, expires in {settings.invite_hours} h): {link}"
            )
    except (AccountError, SchedulingError, ValueError) as exc:
        print(f"error: {exc}", file=sys.stderr)
        return 2
    finally:
        engine.dispose()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
