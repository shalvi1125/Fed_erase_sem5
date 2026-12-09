# syntax=docker/dockerfile:1
# FedErase backend image. Build context is the repository root (see docker-compose.yml).

FROM python:3.11-slim-bookworm AS base
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

# ---------------------------------------------------------------- builder
FROM base AS builder
RUN python -m venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH"
WORKDIR /src

# Third-party dependencies first, so source edits do not invalidate this layer.
# The extra index supplies CPU-only PyTorch wheels (no multi-GB CUDA libraries).
COPY backend/pyproject.toml ./
RUN --mount=type=cache,target=/root/.cache/pip \
    python -c "import tomllib; print('\n'.join(tomllib.load(open('pyproject.toml', 'rb'))['project']['dependencies']))" > /tmp/requirements.txt \
 && pip install --extra-index-url https://download.pytorch.org/whl/cpu -r /tmp/requirements.txt

COPY backend/federase ./federase
RUN --mount=type=cache,target=/root/.cache/pip pip install --no-deps .

# ---------------------------------------------------------------- runtime
FROM base AS runtime
RUN groupadd --system --gid 10001 federase \
 && useradd --system --uid 10001 --gid federase --home-dir /app --no-create-home federase \
 && mkdir -p /app/data /app/checkpoints /app/experiments \
 && chown -R federase:federase /app
COPY --from=builder /opt/venv /opt/venv
ENV PATH="/opt/venv/bin:$PATH" \
    FEDERASE_PROJECT_ROOT=/app
WORKDIR /app
USER federase
EXPOSE 8000
# Apply migrations, then serve. Exactly one API replica should run the job runner.
CMD ["sh", "-c", "python -m federase.cli migrate && exec uvicorn federase.api.main:app --host 0.0.0.0 --port 8000"]
