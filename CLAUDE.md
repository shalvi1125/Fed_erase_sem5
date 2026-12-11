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
      ml/{datasets,models,training,federated,contribution,resources,unlearning,scripts}/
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
Platform (from `backend/`): `python -m federase.cli migrate`, `create-platform-admin
--email ... [--password-stdin]`, `create-hospital --slug --name`, `verify-audit`,
`export-openapi` (rewrites `docs/openapi.json`; a test fails when it is stale).
Demo: `python -m federase.ml.scripts.bootstrap_demo --admin-email ... --invite
hospital_c=...` (hospitals A/B/C, one-time invite links, queues a training job).
Run API (from `backend/`): `uvicorn federase.api.main:app`, then GET /health. The API
process runs the job runner thread (`FEDERASE_JOB_RUNNER_ENABLED`); run ONE such process.
Containerised backend: `docker compose --profile app up -d --build` (in `infra/`).
Experiments (from `backend/`): `python -m federase.ml.scripts.run_baseline --config
../experiments/configs/pathmnist_centralized_quick.yaml` (and `run_fedavg` with a
`kind: fedavg` config; `run_baselines [--seeds ...]` and `run_unlearning` with
`pathmnist_unlearning_demo.yaml`). First run downloads PathMNIST (196 MB) to `data/medmnist/`.
Integration tests skip when services are down; `FEDERASE_REQUIRE_SERVICES=1` makes
them fail instead (CI sets it). Windows: if pip hits WinError 206 (MAX_PATH), the
repo path is too deep for PyTorch; use a short path or enable long paths. The same
limit hits `run_baselines`: its deepest file is ~105 chars below the repo root
(`checkpoints/<run_id>/contributions/round_NNN/<client>.pt` + temp suffix), so keep
the repo path under ~150 chars or point `FEDERASE_CHECKPOINTS_DIR` at a short path.
Frontend (from `frontend/`, Node 22): `npm ci`, `cp .env.example .env.local`, `npm run
dev` (API on :8000 first), `npm run check` (API types vs `docs/openapi.json`, tsc,
eslint, vitest), `npm run build`; `npm run gen:api` after `export-openapi`; `npm run e2e` (needs a running
stack and the `E2E_*` accounts, see `frontend/e2e/README.md`).

## Where things live
- Settings + experiment YAML schema + config hash + paths: `federase/core/config.py`
- Seeding (imports torch; keep it out of config): `federase/core/seeding.py`
- Logging + redaction (rule 3 enforcement): `federase/core/logging.py`
- App factory / ASGI entry: `federase/api/app.py` / `federase/api/main.py`
- Run orchestration + results.json: `federase/ml/experiment.py`; git/env provenance:
  `federase/core/provenance.py`; CLI scripts: `federase/ml/scripts/`
- FedAvg simulation (`FedAvgSetup`: clients, join rounds, `without(client)`) +
  `UpdateTracker` hook (`on_client_update` before aggregation, `on_round_end` with
  weights/global before+after/checkpoints): `federase/ml/federated/fedavg.py`
- Partitioners (iid, dirichlet, presets): `ml/datasets/partitioning.py`; canary rule:
  `ml/datasets/canary.py`
- Contribution tracker + `ContributionRepository` protocol: `ml/contribution/tracker.py`
  (file-backed for offline runs); DB-backed `DbContributionRepository` + secure delta
  erasure: `db/contributions.py`; theory: `docs/influence.md`
- Unlearning baselines / metrics / end-to-end comparison: `ml/unlearning/{baselines,
  metrics,runner}.py`; shared run plumbing (`recorded_run`, `build_federation`):
  `ml/experiment.py`
- FedErase (calibrated subtraction + repair), verification, escalation ladder, HTML
  report: `ml/unlearning/{fed_erase,repair,verification,orchestrator,report}.py`;
  method doc: `docs/fed_erase_method.md`
- Simulated resource profiles + rule-based policy with reason codes:
  `ml/resources/{simulator,policy}.py`; their YAML (thresholds, never in code):
  `experiments/configs/{policy,resources}/`
- Progress events (`EventEmitter` protocol, `ListEventEmitter`): `ml/events.py`
- Checkpoints (format v2: weights + metadata JSON, file SHA-256 verified before
  unpickling, plus `state_sha256` content hash of the tensors; v1 still loads):
  `federase/ml/training/checkpoint.py`. Offline tools use `CoreSettings`
  (`load_core_settings()`), which needs no DB/Redis secrets.
- `.env.example` must list every Settings variable with a comment above it
  (enforced by `tests/test_repo_contracts.py`).
- Platform design + security notes: `docs/platform.md`; contract: `docs/openapi.json`.
- DB: models `db/models.py`; sessions/`transaction()` `db/session.py`; Alembic
  `backend/alembic.ini` + `db/migrations/` (append-only audit triggers in v0001),
  `db/migrate.py`; hash-chained audit `db/audit.py`; accounts/invitations
  `db/accounts.py`; login/MFA/refresh rotation/step-up `db/auth.py`; JWT, TOTP,
  Fernet, token digests `core/security.py`.
- API: deps (`Principal`, roles, step-up, rate limit, DB) `api/deps/`; routes
  `api/routes/{auth,admin,registry,jobs,deletions,audit}.py`; security headers
  `api/middleware.py`. Tenant matrix test: `tests/test_api_tenancy.py` (a new route
  must get a probe there, or that test fails).
- Jobs: queue/scheduling locks `jobs/queue.py`, runner thread `jobs/runner.py`,
  persistent events `jobs/events.py`, handlers `jobs/{training,unlearn}.py`, deletion
  workflow `jobs/deletions.py`. CLI: `federase/cli.py`. Trainable configs
  (`list_training_configs`, `GET /jobs/training/configs`): `fedavg` + unlearning
  section, directly under `experiments/configs`; one training job queued at a time.
- Frontend (`frontend/src/`): tokens `styles/tokens.css` (+ `lib/tokens.ts` for WebGL);
  env `lib/env.ts`; typed client + refresh/step-up retry `lib/api/`; in-memory session
  `lib/auth/`; roles/nav `lib/roles.ts`; landing `components/landing/` (scroll state
  `story.ts`, sections, R3F scenes in `scene/`, static fallbacks `static-art.tsx`);
  chrome (nav, meter, rail, hint) `components/chrome/`; auth screens + step-up modal
  `components/auth/`; app shell + pages `components/app/`, `app/app/`; start training
  `components/app/start-training.tsx`, training progress page `app/app/jobs/[jobId]/`
  (events -> rounds, stage and federation frame in `lib/training.ts`; animated
  diagram + four steps in `components/training/`); dataset gallery
  `components/app/dataset.tsx` (API: `api/routes/datasets.py`, examples from the
  test split in `ml/datasets/preview.py`; run facts from `fl.dataset`/`fl.client_ready`,
  emitted by `jobs/training.py::dataset_events`); small bar charts
  `components/charts/bars.tsx`; audit explainer + hash-chain strip
  `components/app/audit-chain.tsx`; "What to do next" steps per role
  `lib/journey.ts` + animated flowchart `components/dashboards/journey.tsx`; access-request status from
  invitations `lib/access.ts`. Style
  reference: `docs/design-reference/README.md` (frames stay local, git-ignored).
- Unlearning Theater: API `api/routes/unlearning.py` (snapshot + report) and
  `api/schemas/theater.py`; live distance probe `ml/unlearning/probe.py`. Frontend:
  timeline/reducer/derive/fingerprint/playback hook `lib/theater/`, fetch-based SSE
  `lib/api/sse.ts`, page `app/unlearning/[jobId]/`, UI `components/theater/` (scene,
  2D waffle, stepper, panels, charts, controls). Role dashboards
  `components/dashboards/`. E2E (Playwright, real stack) `frontend/e2e/`.

## Conventions
- Dependency pins: lower bound = verified version; upper = next major (next minor for
  0.x, sqlalchemy, torch/torchvision, mypy). flwr pins fastapi/uvicorn/starlette, so
  those follow flwr's ranges.
- DB access from async routes uses the sync SQLAlchemy engine via a worker thread
  (psycopg async does not work on Windows' default Proactor event loop).
- `ExperimentConfig` is strict (no coercion, no unknown keys). Changing its fields
  changes every config hash: bump `schema_version` and update the golden test.
- Never log raw samples or secrets; log shapes and counts. Bulk numbers go in results JSON.
- Randomness: sub-tasks get their own stream via `derive_seed(seed, *parts)` (SHA-256,
  not `hash()`). A FedAvg client's update depends only on the global weights, its own
  data and `derive_seed(seed, "fedavg", client_id, round)` (tested), so one client's
  contribution can be replayed or dropped. Clients are stateless between rounds.
- Normalisation is fixed at federation start from the founding clients (join round
  1); late joiners never influence it. Without every round-1 client (a retrain
  without the only founder) the earliest remaining joiners found it and the rounds
  before are idle: nothing trains, the model is unchanged (tested). Unlearning
  baselines return NEW models and only read original artefacts (tested).
- Clients never pool raw data: normalisation comes from summed per-client
  `ChannelMoments`. Partitions are recorded as official train-split indices (hashes
  and histograms only in `partition.json`).
- Tenancy: every tenant-data query filters by `Principal`; another hospital's row is
  a 404 (same as missing). Routes are plain `def` (threadpool, sync SQLAlchemy);
  only rate limiting and the SSE stream are async.
- Every state change that matters is audited in the same transaction
  (`append_audit`); auth failures are audited too, so commit before raising.
- Schema changes need an Alembic revision (`test_db_schema` compares models with the
  migrated DB). Tests needing a privileged DB (tamper) make their own scratch DB.
- Theater: the scene is a pure function of the reducer state; never animate or show a
  step without its recorded event. Identity colours are `--color-series-*` (validated
  palette), always with labels.
- Frontend: no mock data anywhere (only `src/test/` fakes fetch). Every screen has
  loading, empty and error states. The access token never touches storage; the
  refresh cookie is SameSite=Strict, so app and API must be same-site. Client-only
  pages get their tab title from a tiny server `layout.tsx`. One browser holds one
  session: accepting an invitation signs out whoever is signed in there, and
  `/login?invited=1` never forwards into an existing session. Every overview leads
  with the role's next step (live data, never a guess). Scene code mutates
  three.js objects in `useFrame` (eslint `react-hooks/immutability` is off there only).
- Landing order: scene first, then text. Hero copy and chrome wait for the cube's
  `onIntro` (`data-reveal`, CSS in `globals.css`); section text uses `useScrollScene`
  beats (time-based fades inside pin windows matched to the scene timings), never
  text over a moving scene or a hero cube behind copy. `StaticArt` is only drawn
  without WebGL or with reduced motion.
- Line endings are LF (`.gitattributes`). Checkpoints, datasets and non-JSON results
  are git-ignored (verified by `tests/test_repo_contracts.py::test_gitignore`).

## Phase log
- Phase 0 (foundation): pinned deps, typed settings (env + .env) and strict YAML
  experiment configs with deterministic hashing, seeding, redacting structlog JSON
  logging with request/experiment IDs, docker compose (postgres, redis, backend),
  CI, FastAPI app with only GET /health (real DB + Redis checks).
- Phase 1 (baseline + FedAvg): config schema v2 (`kind`, model, runtime; Dirichlet
  removed until implemented); PathMNIST loader (official splits, uint8 in memory,
  flips), GroupNorm CNN, trainer/evaluator, hashed checkpoints, seeded IID
  partitioner (hospital_a/b/c), plain-PyTorch FedAvg with tracker hook, run scripts
  writing results.json. Quick configs run in minutes on CPU.
- Prompt 2 (measurable target + baselines): config schema v3 (dirichlet/preset
  partitions, `join_rounds`, `unlearning` section with canaries), canary rule,
  `FedAvgSetup` + round-end tracker hook, checkpoint format v2, contribution
  tracker (weighted float32 deltas + SHA-256 + metadata), retrain / subtraction /
  rollback baselines with measured cost, unlearning metrics, `run_baselines`.
- Prompt 3 (FedErase): config schema v4 (`unlearning.urgency/policy_file/
  resources_file`), per-hospital validation partitions, FedErase (per-layer line
  search on remaining hospitals' validation data + early-stopped repair, optional
  float16 uploads), verification thresholds, policy-driven escalation ladder with
  model versions and promotion only on pass, events, `run_unlearning` (JSON + HTML
  report), `run_baselines --seeds` (mean +/- std summary).
- Prompt 4 (secure platform API): 13-table schema via Alembic; Argon2id, invitations
  (hashed, one-time), TOTP MFA (encrypted secrets, replay-safe), 10-min JWT + rotating
  refresh cookie with reuse detection, signed double-submit CSRF, step-up tokens,
  Redis rate limits, strict CORS + security headers; tenant scoping on every route
  (parametrized cross-tenant test); Postgres-backed job queue with one runner thread,
  `fl_training`/`unlearn` jobs on the Prompt 1-3 code, DB contribution records,
  gap-free job events over SSE with Last-Event-ID; deletion workflow with four-eyes
  approval, promotion only on pass, secure delta erasure; append-only hash-chained
  audit log with verification; CLI + `bootstrap_demo`; OpenAPI snapshot.
- Prompt 5 (frontend): Next.js 16 App Router + Tailwind 4; scroll-driven landing (GSAP
  ScrollTrigger + Lenis, one lazy R3F canvas with bloom: cube assembly, cards, split,
  arcs/star/warp, cube grid, mosaic, dotted globe) with reduced-motion, no-WebGL and
  mobile-lite fallbacks; real request-access form and `/health` badge; login, MFA
  verify/enrol (QR), invite accept, session-expired, step-up modal; role-aware app
  shell (overview, models, jobs, deletions, audit, admin) with the MedMNIST banner;
  types from OpenAPI; vitest suite; frontend CI workflow.
- Prompt 6 (Theater + dashboards): new real events (`reference.round/ready`,
  `verify.baseline`, `rollback.round`; per-step/round distance to the reference and
  per-layer norms), training cost in results, `GET /jobs/{id}/theater` (pseudonymous
  peers for hospital admins, step-up evidence from the audit log, audited event
  integrity) and `/report`; audit `target_id` filter. `/unlearning/[jobId]` Theater:
  one reducer over snapshot + events for live (SSE) and replay (play/pause/scrub/
  speed), lazy R3F scene + 2D/stepper fallback; role dashboards with the comparison
  table; hospital admins see their own audit trail; Playwright e2e on a real deletion.
- Navigation pass: invite links no longer land in the admin's session (invite page
  warns and signs out; sign-in after an invite offers "sign out / continue as"); access
  requests get Invite (prefilled form, status from invitations, mailto + copy, "no
  email is sent"); Start training in the UI (`GET /jobs/training/configs`, one training
  job at a time, `rounds` in job params) with a live round-by-round progress page;
  per-role "What to do next" steps on the overview, drawn as an animated flowchart
  (icon nodes, who acts, one detail card; loops off with reduced motion); clearer
  deletions page (one open request, hospital names).
- Visual pass: fewer words, more pictures, all from real records. Training emits
  `fl.dataset`, per-hospital `fl.client_ready` (scoped) and `fl.reconstruction_checked`;
  `GET /datasets/{dataset}/preview` (MedMNIST metadata, class counts, example images
  from the official test split). Training page: four-step progress, a federation
  diagram driven by recorded events, accuracy tiles and charts, the dataset gallery
  with each hospital's slice. Overview: comparison as three column graphs (accuracy, forgetting, storage), no Jobs/Audit
  cards, visual hospital and access-request lists. Models: version cards with accuracy
  bars. Jobs: icon rows. Audit: "why it matters" cards and a linked-block chain strip.
  Hospital overview: contribution rounds as squares. Numbers stay under "Show the
  numbers".
