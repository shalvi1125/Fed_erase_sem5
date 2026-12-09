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

## Backend commands (run from `backend/`, all verified in Phase 0)
Windows (PowerShell):
```
py -3.11 -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
.venv\Scripts\ruff format --check .
.venv\Scripts\ruff check .
.venv\Scripts\mypy
.venv\Scripts\pytest
```
POSIX: same, with `python3.11` and `.venv/bin/...`.
Windows caveat: if the repo sits at a deep path, pip fails with WinError 206
(260-char MAX_PATH). Either create the venv at a short path outside the repo or
enable Windows long-path support. PyTorch's deep install tree makes this likelier.
CI (`.github/workflows/backend.yml`) runs the same four checks.

## Conventions
- Runtime dependencies are added to `backend/pyproject.toml` only in the phase
  that first imports them; no speculative dependencies.
- Line endings are normalised to LF via `.gitattributes` (Windows dev, Linux CI/Docker).
- Model checkpoints (`*.pt`, `*.pth`, `*.ckpt`) and downloaded datasets are never committed.

## Phase log
- Phase 0 (foundation): repo skeleton, tooling (ruff, mypy --strict, pytest),
  package layout, CI workflow. No ML/API/DB code.
