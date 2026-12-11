# Platform backend: accounts, tenancy, jobs, deletions, audit

This is how the secure API (Prompt 4) works and why. The full contract is
[`openapi.json`](openapi.json) (regenerate with `python -m federase.cli export-openapi`;
a test fails when it is stale).

## Roles and tenants

| Role | Tenant | MFA | Can |
|---|---|---|---|
| `platform_admin` | none (all hospitals) | required | invite users, start training, approve or reject deletions, read everything, verify the audit chain |
| `hospital_admin` | exactly one hospital | required | read its own hospital's data, create and submit its own deletion request |
| `auditor` | none (all) or one hospital | optional | read only; platform-wide auditors can verify the audit chain |

A hospital is a tenant, and its `slug` is the federation client id (`hospital_a`, ...).
Every query on tenant data filters by the caller's hospital. A row that belongs to
another hospital is reported as **404**, the same as a missing row, so its existence is
not revealed. `tests/test_api_tenancy.py` sends every route (enumerated from the
OpenAPI document) as hospital A's admin, holding a fresh step-up token, at hospital C's
ids. It checks the status, that none of C's ids or private payloads appear in the
response, and that C's deletion request is untouched. A mutation check (scoping
switched off) makes 10 of those probes fail.

What is shared across tenants: the list of global model versions (the id of another
hospital's unlearning job is hidden), training jobs and their round-level events, and
the public dataset's preview. Per-client training events (`fl.client_ready` with the
hospital's share of the data, `fl.client_update` with its local metrics) are visible
only to that client's hospital.

## Accounts: no public sign-up

- `python -m federase.cli create-platform-admin --email ...` (password prompted, or
  `--password-stdin`). `create-hospital --slug --name` registers a tenant.
- Platform admins create invitations (`POST /admin/invitations`). The link
  `{frontend_origin}/invite#token=...` is returned once. The token is 256 bits, kept
  in the URL fragment (browsers never send it to servers), and stored only as its
  SHA-256. It is single use and expires after `FEDERASE_INVITE_HOURS`.
- `POST /public/access-requests` stores the landing-page form (rate-limited). An
  admin may follow up with an invitation ("Invite" on the request fills in the
  invite form); nothing is automatic, and FedErase sends no email: the admin sends
  the one-time link themselves (copy, or a pre-filled message in their mail app).
- A browser holds one session. Accepting an invitation signs out whoever is signed
  in there, so the new account signs in as itself.
- Passwords: Argon2id (argon2-cffi defaults), 12-128 characters, no email name, not
  too repetitive. Login does the same Argon2 work whether or not the account exists,
  and both failures give the same answer.

## Login, sessions, MFA, step-up

1. `POST /auth/login {email, password}` returns one of three statuses:
   - `mfa_required` with a 5-minute `mfa_token` (the web app keeps it in memory and
     in the tab's sessionStorage, so a reload of the code page keeps the step; it is
     useless without a fresh TOTP code and is removed once the code is accepted);
   - `mfa_enrollment_required`, for admin roles with no TOTP yet;
   - `authenticated`, only for auditors without MFA.
2. Enrolment: `POST /auth/mfa/setup` returns the secret and an `otpauth://` URI, shown
   once. The secret is stored Fernet-encrypted with `FEDERASE_MFA_ENCRYPTION_KEY`.
   `POST /auth/mfa/confirm` with a first code completes enrolment and signs the user in.
3. `POST /auth/mfa/verify` checks the TOTP code: 6 digits, ±1 time step. A time step
   at or before the last accepted one is refused, so a code cannot be replayed.
4. Session response: a 10-minute bearer **access JWT** (HS256, with issuer, audience,
   type, jti and the session id), plus cookies:
   - `federase_refresh`: httpOnly, Secure, SameSite=Strict, Path=/auth;
   - `federase_csrf`: readable by JS, Secure, SameSite=Strict.
5. `POST /auth/refresh` rotates the refresh token. The old token is revoked and
   points at its successor. Presenting a rotated-out token again is treated as theft
   and revokes the whole session family. The family keeps the expiry of its first
   token (`FEDERASE_REFRESH_TOKEN_DAYS`), so MFA is required again at least that often.
6. Access tokens carry the family id. They stop working the moment the family is
   revoked (logout or reuse), not only when they expire.
7. CSRF (only the cookie-authenticated `/auth/refresh` and `/auth/logout`):
   - `X-CSRF-Token` must equal the `federase_csrf` cookie *and* the HMAC of the
     session family (signed double-submit);
   - an `Origin` header, if present, must be `FEDERASE_FRONTEND_ORIGIN`.

   Bearer-authenticated routes are not exposed to CSRF.
8. Step-up: `POST /auth/step-up {password, code}` needs a fresh TOTP code and returns
   a 5-minute `step_up_token`, sent as `X-Step-Up-Token`. Required to **submit** and to
   **approve** a deletion request.
9. Rate limits (Redis, fixed window, per client IP and, for login and MFA, per account
   via a hashed body field):
   - login, MFA, step-up and invitation acceptance: `FEDERASE_AUTH_RATE_LIMIT`
     per `FEDERASE_AUTH_RATE_WINDOW_SECONDS`;
   - session refresh (one per page load or new tab): `FEDERASE_SESSION_RATE_LIMIT`
     per the same window, so normal browsing is never mistaken for an attack;
   - the public form: `FEDERASE_PUBLIC_RATE_LIMIT`.

   If Redis is down these endpoints fail closed (503). Behind a proxy, run uvicorn
   with `--proxy-headers --forwarded-allow-ips` so the IP is the client's.

Other defaults:
- CORS allows only the frontend origin, with credentials.
- Every response carries `nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy:
  no-referrer`, COOP/CORP, HSTS and a Permissions-Policy.
- API responses also get a deny-all CSP and `Cache-Control: no-store`.
- Interactive docs exist only outside production.

## Jobs and events

- **Queue:** jobs are rows in `jobs`. The API process runs one background worker
  thread (`FEDERASE_JOB_RUNNER_ENABLED`) that claims the oldest queued job with
  `SELECT ... FOR UPDATE SKIP LOCKED`. Any process (the CLI, `bootstrap_demo`) can
  enqueue. This replaces arq/Celery, as the prompt asked: there is no extra broker,
  and job state sits next to the data it changes.
- **Restarts:** at start the worker marks jobs left `running` as failed
  ("interrupted"), together with their deletion requests. Run the runner in **one**
  process only.
- **`fl_training`:** queued by a platform admin (`POST /jobs/training` with a config
  from `GET /jobs/training/configs`: a `fedavg` config with an unlearning section,
  directly under `experiments/configs`). The job's params carry the config and its
  round count, so every role can show "round r of n". It then:
  - runs the Prompt 1-3 FedAvg code;
  - stores contribution records in `contribution_records`, with the deltas as
    hash-checked files on disk;
  - checks that the deltas reconstruct the model;
  - registers the model as version 0 of a new lineage and promotes it.
  Hospitals with a completed deletion are left out. Before round 1 it records what
  the run trains on: `fl.dataset` (class names, training images per class summed over
  the hospitals, split sizes, hospitals, rounds, optimiser settings) and one
  `fl.client_ready` per hospital (its sample count, class counts and join round,
  scoped to that hospital). After the rounds, `fl.reconstruction_checked` records the
  reconstruction check (records, max error, tolerance, passed). The job result names
  the `dataset`.
- **Dataset preview:** `GET /datasets/{dataset}/preview` (any signed-in user) returns
  MedMNIST's own metadata (title, description, licence, image size, channels, split
  sizes), the training images per class and six example images per class as PNG data
  URLs. The examples come from the official **test** split, never from a hospital's
  training data (`examples_from: "official test split"`). An unknown dataset, or one
  that is not downloaded yet, is a 404; the endpoint never downloads anything.
- **`unlearn`:**
  - rebuilds the original federation from its training job (deterministic partition,
    hash-checked checkpoints, reconstruction re-checked);
  - retrains the verification reference;
  - runs the Prompt 3 escalation ladder.
- **Events:** stored in `job_events` with the envelope `{id, job_id, type, ts, payload}`.
  `id` is a per-job sequence number. Types:
  - `job.queued|started|succeeded|failed`;
  - `fl.dataset`, `fl.client_ready`, `fl.round_started`, `fl.client_update`,
    `fl.round_aggregated`, `fl.reconstruction_checked`;
  - `reference.round`, `reference.ready` (the verification reference being retrained),
    `verify.baseline` (original and reference evaluations, thresholds);
  - `policy.decided`, `unlearn.influence_loaded` (with per-layer-group norms),
    `unlearn.step` and `repair.round` (each with the measured distance to the
    reference), `rollback.round`, `verify.metrics`, `escalation.triggered`,
    `model.version_created`.
- **Ordering:** one job has one writer, and each event is committed before the next,
  so `id` is gap-free and in commit order. `GET /jobs/{id}/events` is SSE. Reconnect
  with `Last-Event-ID: n` and you receive exactly the events after `n`; the stream
  ends after the final `job.*` event. `GET /jobs/{id}/events/history?after=n` pages
  the same data as JSON. `tests/test_job_events_sse.py` checks this against a real
  uvicorn server: the client drops the stream mid-job, events keep arriving, and the
  reconnect gets the rest with no gap and no duplicate.
- **Auth for SSE:** the stream uses bearer auth (the frontend reads it with `fetch`
  streaming), which is checked when the stream opens.

## Unlearning Theater endpoints

- `GET /jobs/{id}/theater` (unlearn jobs the caller can see; otherwise 404): the
  records the Theater needs besides the events: the deletion request's workflow
  (who and when, plus the step-up that preceded submission and decision, taken from
  the audit log), participants with their measured influence share (sum of recorded
  weighted update norms), the withdrawing hospital's per-round records, model
  versions, and audit entries for the job, request and versions. For each audited
  event milestone it reports whether the stored event payload still matches the
  hash in the audit log. A hospital admin sees other hospitals only as
  "Other hospital N" with their share.
- `GET /jobs/{id}/report`: the job's HTML report, rendered from its results file
  (path checked to stay inside the experiments directory), served with a strict CSP
  (`default-src 'none'`); the frontend shows it in a sandboxed iframe.
- `GET /audit?target_id=...` (repeatable, up to 20) filters entries by target.

## Deletion workflow

`draft -> submitted -> approved | rejected -> running -> completed | failed`

- Only an admin of the hospital can create and submit its request. Submitting needs
  step-up. There is at most one active request per hospital (partial unique index).
- Approval needs a `platform_admin` who is **not the requester**, plus step-up.
  Rejection also needs a platform admin who is not the requester. Decisions are final.
- A request applies to the active model's lineage, and the hospital must have taken
  part in it. At most one deletion is applied per lineage, because the unlearning
  methods start from the original model. Later requests wait for a new training run,
  which leaves out every hospital with a completed deletion.
- Training and unlearning never overlap, both checked under an advisory lock:
  - a deletion cannot be approved while a training job is queued or running;
  - training cannot be queued while an unlearning job is, or while another training
    job is queued or running (one training run at a time).

  Otherwise a training run that started before a deletion could later promote a model
  that still contains the deleted hospital's influence.
- On approval the `unlearn` job runs and every ladder version is registered:
  - **On a pass:** the passing version becomes active and the previous one is kept as
    `superseded`. Then the hospital's stored deltas, in every training run, are
    overwritten with random bytes, fsynced and unlinked. Their rows are marked deleted
    and the erasure is recorded on the request and in the audit log.
  - **On no pass:** the request is `failed`, nothing is promoted and the deltas are kept.
- The request's `result` holds measured forgetting, utility, distance to the retrained
  reference and cost per attempt, with "Approximate unlearning: measured, not proven."

## Audit log

- **Entries:** each entry stores actor, role, tenant, action, target, a small payload,
  `payload_hash = SHA-256(canonical JSON)`, `prev_hash` and
  `hash = SHA-256(canonical JSON of all fields + prev_hash)`.
- **Appends:** each append takes a transaction-scoped advisory lock and commits with
  the action it records.
- **Append-only:** triggers reject `UPDATE`, `DELETE` and `TRUNCATE` for every role.
- **Verification:** `GET /audit/verify` (platform-wide roles) and
  `python -m federase.cli verify-audit` recompute the chain and return the first
  broken link with a reason.
- **What is audited:**
  - auth events (logins, failures, MFA, refresh rotation and reuse, step-up, logout);
  - invitations;
  - job creation and job milestones (with the SHA-256 of the event payload);
  - deletion transitions, model versions and promotions, delta erasure.

## Limits (stated, not hidden)

- **The audit log is tamper-evident, not tamper-proof.** A database owner can disable
  the trigger and rewrite rows. The chain then reports the first broken entry (tested
  for edits, consistent rewrites and deletions). Rewriting the whole tail
  consistently would go unnoticed unless the head hash is anchored elsewhere, which is
  not done yet.
- **Delta erasure is best effort on modern storage.** On SSDs and copy-on-write or
  journaling file systems, an overwrite does not guarantee that old blocks are
  physically gone; the record says exactly what was done. The superseded models
  still contain the hospital's influence; they are kept for audit, not served.
- **Sessions:** access JWTs are checked against the session family on every request
  (one indexed query). An SSE stream checks the token only when it opens.
- **Lockouts:** per-account login limits let an attacker lock a known account out for
  one window (the usual trade-off against password guessing).
- **Runner:** single process. A job interrupted by a restart is marked failed, not
  resumed.

## Acceptance run (2026-12-09)

[`acceptance.json`](../experiments/results/20261209T154140Z_platform-acceptance/acceptance.json)
records it. The run used real HTTP against uvicorn with the job runner, plus the dev
PostgreSQL and Redis:
- invite, password, MFA, login, logout, and refresh rotation with reuse detection;
- an 8-round FedAvg training job (test accuracy 0.768), streamed over SSE;
- hospital_c's deletion request, submitted with step-up and approved by the platform
  admin with step-up.

The unlearn job streamed 23 events across a forced reconnect. FedErase (v1) failed
the utility, forgetting and distance checks. The ladder escalated to rollback (v2,
test accuracy 0.744), which passed and was promoted, and v0 was superseded. Then
hospital_c's 6 stored deltas (12 files) were overwritten and unlinked. The audit chain
verified over 59 entries. In a scratch copy, a forged `deletion.approved` actor was
reported as the first broken link.
