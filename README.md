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

Each later phase is built and verified before the next one starts.

## Prerequisites
- Python **3.11**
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
Redis passwords. Then start PostgreSQL and Redis:

```powershell
cd infra
docker compose up -d
docker compose ps
cd ..
```

Run the API and check it:

```powershell
cd backend
.venv\Scripts\uvicorn federase.api.main:app
```

```powershell
Invoke-RestMethod http://127.0.0.1:8000/health | ConvertTo-Json -Depth 4
```

> **Long paths:** if `pip install` fails with `WinError 206` / "filename too long",
> the repository is too deep for Windows' 260-character limit (PyTorch has deep
> paths). Clone to a short path such as `C:\src\fed-erase`, or enable long-path
> support (`LongPathsEnabled` in the registry, needs admin).

## Setup: Linux / macOS

```bash
python3.11 -m venv backend/.venv
# Linux: add --extra-index-url https://download.pytorch.org/whl/cpu for CPU-only PyTorch
backend/.venv/bin/python -m pip install -e "backend[dev]"
backend/.venv/bin/python -m federase.core.env_init

(cd infra && docker compose up -d && docker compose ps)

cd backend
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

## Configuration

- **Runtime settings** come from environment variables and the root `.env`.
  Every variable is documented in [`.env.example`](.env.example), and a test
  keeps that file in sync with the code. Real environment variables override `.env`.
- **Experiment configs** are YAML files in `experiments/configs/`, validated
  strictly: unknown keys, wrong types and duplicate keys are errors.
  `ExperimentConfig.config_hash()` is a SHA-256 of the validated content and does
  not change with formatting, key order or explicitly written defaults.

  ```yaml
  name: bloodmnist-fedavg-iid
  seed: 1234
  dataset:
    name: bloodmnist        # any MedMNIST 2D dataset
    image_size: 28          # 28 | 64 | 128 | 224
  federation:
    num_clients: 5
    rounds: 10
    partition: iid          # iid | dirichlet (then set dirichlet_alpha)
  training:
    batch_size: 64
    learning_rate: 1e-3
    local_epochs: 1
  ```

- **Seeding:** `federase.core.seeding.seed_everything(seed)` seeds Python, NumPy
  and PyTorch, and turns on PyTorch's deterministic algorithms.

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
frontend/     Next.js dashboard (later phase)
experiments/  configs/ (YAML) and results/ (small JSON summaries only)
infra/        docker-compose.yml and the backend Dockerfile
docs/         design notes
```
