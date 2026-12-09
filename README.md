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
| 0 | Repo skeleton, tooling, CI | done |

Later phases are added one at a time, each verified before the next starts.

## Development

Requires Python 3.11.

```powershell
cd backend
py -3.11 -m venv .venv
.venv\Scripts\python -m pip install -e ".[dev]"
.venv\Scripts\ruff format --check .
.venv\Scripts\ruff check .
.venv\Scripts\mypy
.venv\Scripts\pytest
```

On Linux/macOS use `python3.11 -m venv .venv` and `.venv/bin/...`.

## Layout
```
backend/      FastAPI service and ML core (package: federase)
frontend/     Next.js dashboard
experiments/  YAML configs and results JSON for reproducible runs
infra/        Docker Compose and Dockerfiles
docs/         Design notes
```
