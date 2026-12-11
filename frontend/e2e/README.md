# End-to-end checks

`app.spec.ts` signs in as the platform admin and the hospital admin (reloading the
code page first, which must keep the sign-in step), then opens every app page for
that role, a job's progress page and, when there is one, a deletion's Theater. It
fails on a console error, an uncaught page error, a failed or 5xx API call, or an
error panel on the page. It changes nothing, so it is safe to run on any stack.

`theater.spec.ts` drives a REAL deletion through a running stack and watches the
Unlearning Theater live, then replays the same job. Nothing is mocked; it creates
a deletion request, approves it and runs a real unlearning job (minutes on CPU).

What it checks:
- **Live:** at every sync point the steps on screen are exactly those implied by the
  job's stored events up to the page's last applied event: none early, none missing.
- **Replay = live:** scrubbing to each live frame's position gives the same state
  fingerprint, steps and dissolved-cube count; walking the replay one entry at a
  time stays consistent at every position; playing at 16x never runs ahead; a fresh
  load ends on the live run's final fingerprint.

Prerequisites: the API with its job runner, the web app (`npm run build && npm start`),
a finished federated training that includes the hospital, and no deletion already
applied for that hospital. Use a disposable database: the check leaves a completed
deletion behind.

| Variable | Meaning |
| --- | --- |
| `E2E_ADMIN_EMAIL`, `E2E_ADMIN_PASSWORD`, `E2E_ADMIN_TOTP_SECRET` | a platform admin with MFA enrolled |
| `E2E_HOSPITAL_EMAIL`, `E2E_HOSPITAL_PASSWORD`, `E2E_HOSPITAL_TOTP_SECRET` | the withdrawing hospital's admin |
| `E2E_BASE_URL` / `E2E_API_URL` | default `http://localhost:3000` / `http://localhost:8000` |
| `E2E_CHANNEL` | installed browser channel, default `msedge` |
| `E2E_FRAMES_DIR` | optional: save live frames, replay frames, one frame + panel per phase, and `summary.json` |

Without the account variables the test is skipped. Run with `npm run e2e`.
Secrets come from the environment only; never commit them.
