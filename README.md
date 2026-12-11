# FedErase

Resource-adaptive federated unlearning for collaboratively trained
medical-image classifiers.

Several simulated hospitals train one classifier with federated learning
(Flower + FedAvg) without sharing raw data. When a hospital asks for its data's
influence to be removed, FedErase picks an unlearning strategy that fits the
resources available, applies it, repairs the model, checks forgetting against a
retrained reference model, escalates to a costlier strategy if that check
fails, and records every step in a tamper-evident audit log.

## Honest scope
- "Hospitals" are partitions of a public, de-identified dataset
  ([MedMNIST](https://medmnist.com/)). No real patient data is used.
- Unlearning here is **approximate**. FedErase reports measured forgetting,
  utility, distance to a retrained reference and cost side by side. It never
  claims proof of deletion.

## Status
| Phase | Scope | State |
|---|---|---|
| 0 | Monorepo foundation: config, logging, infra, CI, `GET /health` | done |
| 1 | PathMNIST centralized baseline and simulated 3-hospital FedAvg (plain PyTorch) | done |
| 2 | Non-IID partitions, late joiners, canaries, contribution tracking, unlearning baselines | done |
| 3 | FedErase method, resource-aware policy, verification, escalation ladder, reports | done |
| 4 | Secure API: invitations, Argon2id + TOTP MFA, rotating refresh tokens, tenant scoping, jobs with SSE events, four-eyes deletion workflow, hash-chained audit log | done |
| 5 | Next.js frontend: scroll-driven 3D landing page, request-access form, auth screens (login, MFA, invite, step-up), role-aware app shell | done |
| 6 | Unlearning Theater (live + replay, 3D and 2D, driven only by recorded events and DB records) and role dashboards | done |

Each later phase is built and verified before the next one starts.

## Prerequisites
- Python **3.11**
- Node.js **22** (frontend)
- Docker with Compose v2 (Docker Desktop on Windows/macOS)
- Git

## Setup: Windows (PowerShell)

Run from the repository root.

```powershell
py -3.11 -m venv backend\.venv
backend\.venv\Scripts\python -m pip install -e "backend[dev]"
backend\.venv\Scripts\python -m federase.core.env_init
```

`env_init` writes `.env` from `.env.example` with freshly generated database and
Redis passwords, a JWT signing secret and the MFA encryption key. An older `.env`
gains the new secrets with `env_init --add-missing`. Then start PostgreSQL and Redis:

```powershell
cd infra
docker compose up -d
docker compose ps
cd ..
```

Create the schema and the first platform admin (password prompted; MFA is set up at
first login), then run the API and check it:

```powershell
cd backend
.venv\Scripts\python -m federase.cli migrate
.venv\Scripts\python -m federase.cli create-platform-admin --email you@example.org
.venv\Scripts\uvicorn federase.api.main:app
```

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health | ConvertTo-Json -Depth 4
```

> **Long paths:** if `pip install` fails with `WinError 206` / "filename too long",
> the repository is too deep for Windows' 260-character limit (PyTorch has deep
> paths). Clone to a short path such as `C:\src\fed-erase`, or enable long-path
> support (`LongPathsEnabled` in the registry, needs admin). `run_baselines` writes
> files about 105 characters below the repository root, so keep the repository
> path under about 150 characters there, or set `FEDERASE_CHECKPOINTS_DIR` to a
> short directory.

## Setup: Linux / macOS

```bash
python3.11 -m venv backend/.venv
# Linux: add --extra-index-url https://download.pytorch.org/whl/cpu for CPU-only PyTorch
backend/.venv/bin/python -m pip install -e "backend[dev]"
backend/.venv/bin/python -m federase.core.env_init

(cd infra && docker compose up -d && docker compose ps)

cd backend
.venv/bin/python -m federase.cli migrate
.venv/bin/python -m federase.cli create-platform-admin --email you@example.org
.venv/bin/uvicorn federase.api.main:app
# in another terminal
curl -s http://127.0.0.1:8000/health
```

## Verify

From `backend/` with the venv active (or prefix the commands with `.venv\Scripts\`
or `.venv/bin/`):

```bash
ruff format --check .
ruff check .
mypy
pytest
```

Integration tests (marked `integration`) talk to the real PostgreSQL and Redis
from `infra/docker-compose.yml`. When those are not running, the tests are skipped
with a reason. Set `FEDERASE_REQUIRE_SERVICES=1` (as CI does) to make them fail
instead. `pytest -m "not integration"` runs only the self-contained tests.

## `GET /health`

Returns `200` when PostgreSQL answers `SELECT 1` and Redis answers an authenticated
`PING` within `FEDERASE_HEALTH_TIMEOUT_SECONDS`, and `503` otherwise. The body
gives each dependency's status and measured latency. On failure it names only the
error class; full details go to the server log. Every response carries an
`X-Request-ID` header, which also appears in that request's log lines.

## Containerised backend

`docker compose up -d` starts only PostgreSQL and Redis, so port 8000 stays free
for a local `uvicorn`. To also run the backend image (CPU-only PyTorch, non-root,
read-only filesystem):

```bash
cd infra
docker compose --profile app up -d --build
```

The container applies migrations before it starts serving. Training jobs also need
the experiment configs and the dataset inside the container, which the image does not
ship yet; run training from a local `uvicorn` for now.

## Platform API

Design and security notes: [docs/platform.md](docs/platform.md). Contract:
[docs/openapi.json](docs/openapi.json) (`python -m federase.cli export-openapi`).

- **No public sign-up.** Platform admins come from the CLI; everyone else from a
  one-time, expiring invitation link (`POST /admin/invitations`). The landing-page
  form posts to `POST /public/access-requests` (rate-limited).
- **Login:** password, then a TOTP code (mandatory for platform and hospital admins).
  The session is a 10-minute bearer token plus a rotating refresh token in an
  httpOnly, Secure, SameSite=Strict cookie. Reusing a rotated refresh token ends the
  session. Sensitive actions need a 5-minute step-up token (password + fresh code).
- **Tenancy:** a hospital admin sees only their hospital's data; anything else is a 404.
- **Jobs:** `fl_training` and `unlearn` run in a background thread of the API process.
  Progress events stream over SSE (`GET /jobs/{id}/events`, resumable with
  `Last-Event-ID`) and page as JSON (`.../events/history`).
- **Deletion:** a hospital admin drafts and submits (step-up); a different platform
  admin approves (step-up). The unlearning job runs, promotes the new model version
  only if verification passes, then erases the hospital's stored updates.
- **Audit:** an append-only, SHA-256 hash-chained log. `GET /audit/verify` or
  `python -m federase.cli verify-audit` reports the first broken link.

Demo bootstrap (after `create-platform-admin`; the running API's job runner picks up
the training job):

```bash
python -m federase.ml.scripts.bootstrap_demo --admin-email you@example.org \
    --invite hospital_a=admin-a@example.org --invite hospital_c=admin-c@example.org
```

It registers hospitals A, B and C, prints each invitation link once and queues a
training job on `pathmnist_unlearning_demo.yaml`.

## Frontend

Next.js (App Router, TypeScript strict), Tailwind, GSAP ScrollTrigger + Lenis, React
Three Fiber + drei + postprocessing, Framer Motion, TanStack Query, react-hook-form +
zod. API types are generated from [docs/openapi.json](docs/openapi.json).

```bash
cd frontend
npm ci
cp .env.example .env.local   # NEXT_PUBLIC_API_BASE_URL, optional NEXT_PUBLIC_GITHUB_URL
npm run dev                  # http://localhost:3000 (start the API on :8000 first)
npm run check                # API types current + typecheck + lint + unit tests
npm run build && npm start   # production build
npm run gen:api              # after `export-openapi` changes the contract
```

- **Fonts:** Inter Tight (neo-grotesque sans) and Instrument Serif italic (one accent
  word per headline), both free on Google Fonts, self-hosted by `next/font`.
- **Design:** style reference and tokens in
  [docs/design-reference/README.md](docs/design-reference/README.md); every colour
  is a CSS variable in `frontend/src/styles/tokens.css`.
- **Landing:** one fixed, lazily loaded WebGL canvas behind scroll-pinned sections.
  Reduced motion, missing WebGL or a canvas error switch to static SVG/CSS art; phones
  and coarse pointers get a lite scene (no post-processing, fewer instances).
- **Real data only:** the request-access form posts to `POST /public/access-requests`
  (validation, success, error and rate-limit states); the footer badge polls
  `GET /health`. There are no stats, logos, testimonials or social icons; the Source
  link appears only when `NEXT_PUBLIC_GITHUB_URL` is set.
- **Auth:** the access token lives in memory only; a single-flight silent refresh
  uses the httpOnly cookie. The 5-minute MFA step token is mirrored to the tab's
  sessionStorage, so reloading the code page (or a new deployment) keeps the step. Routes under `/app` redirect to `/login?next=...`; MFA
  verify and enrolment (QR + setup key), invite acceptance, a session-expired page and
  a reusable step-up modal (opened automatically on `403 X-Step-Up-Required`).
  The backend issues no recovery codes, and the enrolment screen says so. Opening an
  invitation in a browser where someone is signed in says so and signs them out on
  accept, so the new account always signs in as itself.
- **Getting around:** every overview starts with "What to do next": the train,
  request, approve, unlearn and check steps for that role, each with its state read
  from live data and a button to the right page. Platform admins start training from
  Jobs or Models and watch it on `/app/jobs/<id>`: four steps, a federation diagram
  (weights flowing to the hospitals, updates flowing back, each only once its event
  is recorded), validation and per-hospital accuracy, and the dataset itself (example
  images per class from MedMNIST's public test split, class shares, each hospital's
  slice). Access requests have an Invite button that fills in the invite form.
- **Cookies across origins:** the refresh cookie is `SameSite=Strict`, so the app and
  the API must be same-site (localhost:3000 + localhost:8000 works). In production,
  serve both under one domain (reverse proxy) and set `FEDERASE_FRONTEND_ORIGIN`.
- **Windows:** keep the repo path short (see the long-paths note above); `node_modules`
  paths are deep.

### Unlearning Theater and dashboards

`/unlearning/<jobId>` shows what an unlearning job really did, phase by phase:
request and authorization (with step-up times from the audit log), the policy
decision (resource signals, strategy, reason codes), the hospital's stored influence,
layer-by-layer subtraction with the live distance to the retrained reference, repair
rounds, verification gauges against their thresholds, escalation along the strategy
ladder, and the result (original vs unlearned vs retrained, report, audit entries).

- **A pure function of recorded data.** The page loads the job's snapshot
  (`GET /jobs/{id}/theater`) and every event (`.../events/history`, then the SSE stream
  while it runs) and folds them with one reducer (`src/lib/theater/reducer.ts`). A
  step that has no event is not shown; every time shown is the recorded one.
- **Cubes = measured influence.** The 10x10 grid is the global model; each hospital
  owns cubes in proportion to its share of the summed recorded weighted update norms
  (largest-remainder rounding). During subtraction, the withdrawing hospital's cubes
  dissolve in proportion to the update energy subtracted so far (per-layer norms in
  `unlearn.influence_loaded`). Jobs recorded before Prompt 6 lack those norms, so
  their cubes only change when a version is promoted.
- **Live and replay** use the same timeline: live follows the stream; replay plays,
  pauses, scrubs and changes speed (real gaps between events, clamped to 0.35-6 s).
  A state fingerprint makes "replay = live" checkable.
- **Accessible fallback:** reduced motion, no WebGL or a scene error switch to a 2D
  grid; the ordered stepper is always there, and each chart has a values table.
- **Dashboards (`/app`)** depend on the role and favour pictures over text (the
  numbers stay one click away under "Show the numbers"): hospital admins see model
  version cards, their contribution rounds as squares (stored or erased), their
  deletion requests and their audit trail; platform admins see the active model, the
  approval inbox, the original vs unlearned vs retrained comparison as three column
  graphs (accuracy, forgetting with the retrained goal, storage; distance, time and
  communication in the numbers table), hospitals and invitations, and access requests; auditors see why the
  audit log matters, verification and the latest entries. The Audit page draws the
  newest entries as linked blocks of the hash chain.
- **End-to-end check:** `npm run e2e` (Playwright, installed Edge) runs a real deletion
  against a running stack; see [frontend/e2e/README.md](frontend/e2e/README.md).
- **Acceptance run (2026-12-10, CPU, fresh database):** Hospital C's deletion ran as
  job `e164762a` (39 events). FedErase subtracted 96.3% of the hospital's update
  energy over 11 layer groups, but verification failed on utility (3.16 pts drop vs a
  2.00 threshold), forgetting (11.51 vs 5.00 pts) and distance (0.752 vs 0.500), so
  the ladder escalated to rollback, which passed and was promoted as v2 (here it
  matched the retrained reference exactly: test accuracy 74.4%, distance 0.000).
  Every phase appeared live only once its event was stored (live lag 0.3-1.1 s). The
  replay reproduced the live state fingerprint at all 9 live sync points and after a
  fresh load; walked one entry at a time (44 positions) and played at 16x, it never
  showed a step before its event.

Known differences from the style reference (checked side by side at 1280x720): the
enlarged cube is a lit rounded cube rather than a flat translucent diamond; the cube
grid reads paler than the reference's deep blue; the right rail holds two real
actions instead of social icons; "Sign up" is "Request access" because there is no
public sign-up; the reference's product-terminal segment is omitted (no mock UI).

## Configuration

- **Runtime settings** come from environment variables and the root `.env`.
  Every variable is documented in [`.env.example`](.env.example), and a test
  keeps that file in sync with the code. Real environment variables override `.env`.
- **Experiment configs** are YAML files in `experiments/configs/`, validated
  strictly: unknown keys, wrong types and duplicate keys are errors.
  `ExperimentConfig.config_hash()` is a SHA-256 of the validated content and does
  not change with formatting, key order or explicitly written defaults.

  ```yaml
  schema_version: 3
  kind: fedavg              # fedavg | centralized (centralized has no federation section)
  name: pathmnist-fedavg-quick
  seed: 42
  dataset:
    name: pathmnist         # single-label MedMNIST 2D dataset, official splits
    max_train_samples: 20000  # optional seeded subset of the train split
    augment: true           # random flips on training batches only
  model: {width: 16, dropout: 0.2}
  training:
    epochs: 1               # total epochs (centralized) or local epochs per round (fedavg)
    batch_size: 128
    learning_rate: 1.0e-3
    optimizer: adam         # adam | sgd (then momentum)
  federation:
    num_clients: 3          # hospital_a, hospital_b, hospital_c
    rounds: 5
    partition: iid          # iid | dirichlet (+ dirichlet_alpha) | preset (+ preset)
    join_rounds: {}         # e.g. {hospital_c: 3}; default round 1
  unlearning:               # optional; used by run_baselines
    target_client: hospital_c
    canary_fraction: 0.05   # optional evaluation technique (see docs/influence.md)
    canary_label: 0
  runtime: {device: auto}   # auto = CUDA if available, else CPU
  ```

- **Seeding:** `federase.core.seeding.seed_everything(seed)` seeds Python, NumPy
  and PyTorch, and turns on PyTorch's deterministic algorithms.

## Experiments

The dataset is PathMNIST (9 tissue classes, 28x28 RGB, official
train/val/test splits) from the `medmnist` package. On first use it is
downloaded (196 MB, MD5-checked) into `data/medmnist/`, which git ignores.
The "hospitals" are seeded partitions of its training split: IID, Dirichlet
label skew (`dirichlet_alpha`), or the `distinct_c` preset, where hospital_c
holds 70% of classes 3, 7 and 8 and 5% of every other class.

```powershell
cd backend
python -m federase.ml.scripts.run_baseline --config ../experiments/configs/pathmnist_centralized_quick.yaml
python -m federase.ml.scripts.run_fedavg   --config ../experiments/configs/pathmnist_fedavg_quick.yaml
python -m federase.ml.scripts.run_baselines --config ../experiments/configs/pathmnist_unlearning_demo.yaml
python -m federase.ml.scripts.run_baselines --config ../experiments/configs/pathmnist_unlearning_demo.yaml --seeds 42 43 44
python -m federase.ml.scripts.run_unlearning --config ../experiments/configs/pathmnist_unlearning_demo.yaml
```

Each run writes `experiments/results/<UTC time>_<name>/results.json`. It records
the config and its hash, the seed, the git commit (flagged if the tree is dirty),
the device and library versions, timings, per-epoch or per-round validation
metrics, per-client metrics (samples, loss, update L2 norm, training time) and
test metrics. FedAvg runs also write `partition.json`: per-hospital counts,
class histograms and index hashes. Checkpoints go to `checkpoints/<run id>/`
(git-ignored). Each has a weights file plus a metadata JSON, both covered by
SHA-256, and loading refuses a checkpoint whose hash does not match. The
`*_quick` configs run in a few minutes on a laptop CPU. The `*_full` configs
use all 89,996 training images. Each centralized/FedAvg pair shares a seed,
initial weights, model, optimiser and number of passes over the data.

`run_baselines` trains the federation while storing every hospital's weighted
update per round (float32 tensor + SHA-256 + metadata). It checks that
`w_0 + sum(deltas)` reproduces the final model. It then unlearns
`unlearning.target_client` three ways, each producing a new model:
- full retrain without it
- naive subtraction of its stored deltas
- rollback to the last checkpoint before it joined, then continuing without it

It prints and saves a table with test accuracy and loss, the forgetting gap on
the target's samples, the canary success rate, the L2 distance to the retrained
reference, and the measured cost (wall time, rounds, bytes communicated,
storage). [`docs/influence.md`](docs/influence.md) has the formulas and explains
why subtraction is only approximate. Canaries are synthetic and planted only to
make forgetting measurable. Results flag them as an evaluation technique.

When the config's `unlearning` section names a `policy_file` and a
`resources_file`, the comparison also includes **FedErase**: per-layer
calibrated subtraction of the target's deltas (line search on the remaining
hospitals' validation data only), then a few FedAvg repair rounds that stop
early once validation accuracy recovers. `--seeds 42 43 44` repeats the whole
comparison per seed and writes `<UTC time>_seed-summary/summary.json` with
mean and sample standard deviation.

`run_unlearning` runs the escalation ladder: FedErase, then extra repair,
then rollback + continue, then full retrain. Each attempt is a new model
version, verified against the retrained reference with the YAML thresholds
(utility drop, forgetting gap, canary gap, distance ratio). A version is
promoted to `active` only if it passes, and nothing is promoted if every rung
fails. The run writes `results.json` (attempts, reason codes, versions and
every progress event) and a printable `report.html`.

- Policy, line-search, repair and verification thresholds:
  `experiments/configs/policy/fed_erase_default.yaml`.
- Simulated hospital resources:
  `experiments/configs/resources/demo_hospitals.yaml`.

Both are configurable heuristics, not proven-optimal values. The resource
profiles are simulated; they steer the policy but do not slow training down.
[`docs/fed_erase_method.md`](docs/fed_erase_method.md) describes the algorithm
and where it is approximate.

## Logging

One JSON object per line (`FEDERASE_LOG_FORMAT=console` for development), with
`request_id` and `experiment_id` attached from context. A redaction step runs
on every record, including uvicorn and library logs. It masks secrets (by key,
`SecretStr`, credentials in URLs, bearer tokens, JWTs) and replaces raw data
(arrays, tensors, images, bytes, long numeric lists, sample-like keys) with a
shape summary. Tracebacks are logged without local variables.

## Layout
```
backend/      FastAPI service and ML core (package: federase)
frontend/     Next.js app: landing page, auth screens, dashboard shell
experiments/  configs/ (YAML) and results/ (small JSON summaries only)
infra/        docker-compose.yml and the backend Dockerfile
docs/         design notes
```
