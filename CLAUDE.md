# FedErase: Master Context

## What this project is
FedErase is a resource-adaptive federated unlearning platform. Multiple
hospitals collaboratively train one medical-image classifier via federated
learning (Flower + FedAvg) without sharing raw data. When a hospital requests
deletion of its data's influence, the platform records per-client contributions
during training, selects an unlearning strategy based on resource conditions,
applies it, repairs the model, verifies forgetting vs. a retrained reference,
escalates to costlier strategies if verification fails, and records everything
in a tamper-evident audit log. A Next.js dashboard shows this live, with an
animated visualization of the unlearning process driven by REAL backend events.

## Stack (fixed)
- Backend: Python 3.11, FastAPI, Pydantic v2, SQLAlchemy 2 + Alembic,
  PostgreSQL, Redis, a real job queue (arq or Celery), PyTorch, Flower (flwr).
- Frontend: Next.js (App Router), TypeScript, Tailwind, Framer Motion.
- Infra: Docker Compose, GitHub Actions, pytest, Playwright (later).

## Non-negotiable rules
1. NO MOCKS in product code. No hardcoded metrics, fake users, placeholder
   data, or simulated API responses. Everything shown in the UI comes from
   real DB records or real experiment runs. Test fixtures live only in tests/.
2. Honest labeling. Hospitals are partitions of a public de-identified
   dataset (MedMNIST). Unlearning is APPROXIMATE; never claim a proof of
   deletion. Report measured forgetting, utility, distance to retrained
   reference, and cost together.
3. Security by default: Argon2 password hashing, short-lived JWT access
   tokens + rotating refresh tokens, TOTP MFA, RBAC, strict tenant scoping
   on every query, rate limiting, input validation, no secrets in git,
   no raw samples in logs.
4. Reproducibility: every experiment has a YAML config, seed, timestamp, git
   commit, and results JSON. Checkpoints carry a SHA-256 hash verified on load.
5. Build one verified phase at a time. Never start a later phase early.
   After each phase: run the tests, run the acceptance commands, and report
   exactly what passed and failed. Never claim something works unless you ran it.
6. Code quality: typed Python (mypy-clean), ruff-formatted, small modules,
   docstrings on public functions, tests for every module. Commit after each
   phase with a clear message.
7. If a requirement is ambiguous or a better production-grade approach
   exists, say so briefly and proceed with the best option; don't silently
   deviate.

## Repo layout
```
fed-erase/
  backend/
    federase/
      ml/{datasets,models,training,federated,contribution,resources,unlearning}/
      api/{routes,schemas,deps}/
      core/        (config, logging, security)
      db/          (models, migrations)
      jobs/
    tests/
    pyproject.toml
  frontend/
  experiments/{configs,results}/
  infra/           (docker-compose, Dockerfiles)
  docs/
  CLAUDE.md  README.md  .gitignore
```

## Commands
Setup (repo root; Windows shown, POSIX uses `python3.11` and `.venv/bin/`):
```
py -3.11 -m venv backend\.venv
backend\.venv\Scripts\python -m pip install -e "backend[dev]"
backend\.venv\Scripts\python -m federase.core.env_init   # writes .env with generated secrets
cd infra; docker compose up -d                           # postgres + redis (healthchecked)
```
Checks (from `backend/`): `ruff format --check .`, `ruff check .`, `mypy`, `pytest`.
Run API (from `backend/`): `uvicorn federase.api.main:app`, then GET /health.
Containerised backend: `docker compose --profile app up -d --build` (in `infra/`).
Integration tests skip when services are down; `FEDERASE_REQUIRE_SERVICES=1` makes
them fail instead (CI sets it). Windows: if pip hits WinError 206 (MAX_PATH), the
repo path is too deep for PyTorch; use a short path or enable long paths.

## Where things live
- Settings + experiment YAML schema + config hash + paths: `federase/core/config.py`
- Seeding (imports torch; keep it out of config): `federase/core/seeding.py`
- Logging + redaction (rule 3 enforcement): `federase/core/logging.py`
- App factory / ASGI entry: `federase/api/app.py` / `federase/api/main.py`
- `.env.example` must list every Settings variable with a comment above it
  (enforced by `tests/test_repo_contracts.py`).

## Conventions
- Dependency pins: lower bound = verified version; upper = next major (next minor for
  0.x, sqlalchemy, torch/torchvision, mypy). flwr pins fastapi/uvicorn/starlette, so
  those follow flwr's ranges.
- DB access from async routes uses the sync SQLAlchemy engine via a worker thread
  (psycopg async does not work on Windows' default Proactor event loop).
- `ExperimentConfig` is strict (no coercion, no unknown keys). Changing its fields
  changes every config hash: bump `schema_version` and update the golden test.
- Never log raw samples or secrets; log shapes and counts. Bulk numbers go in results JSON.
- Line endings are LF (`.gitattributes`). Checkpoints, datasets and non-JSON results
  are git-ignored (verified by `tests/test_repo_contracts.py::test_gitignore`).

## Phase log
- Phase 0 (foundation): pinned deps, typed settings (env + .env) and strict YAML
  experiment configs with deterministic hashing, seeding, redacting structlog JSON
  logging with request/experiment IDs, docker compose (postgres, redis, backend),
  CI, FastAPI app with only GET /health (real DB + Redis checks).
