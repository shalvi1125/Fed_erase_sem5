# Manual test plan (Prompts 0-6)

A hands-on walk through the whole platform, with the result you should see for each
step. Follow the sections in order: a deletion can be applied only once per trained
model, so the rejection test (section 4) comes before the real deletion (section 5).

Expected numbers come from the acceptance run on 2026-12-10 (same config, same seed,
CPU). Training is deterministic on the same machine, so your values should match
exactly. On other hardware they may differ slightly; the pass/fail outcomes should
not change. Times (seconds, timestamps) always differ.

## Before you start

- **Running:** Postgres and Redis (Docker), the API on http://localhost:8000 (it also
  runs the job queue) and the web app on http://localhost:3000.
- **Accounts:** the local file `local-testing/accounts.md` (kept out of git) has the
  platform admin's sign-in and one-time invitation links for the Hospital C and
  Hospital A admins.
- **An authenticator app** (Microsoft Authenticator, Google Authenticator, 1Password,
  and so on). Without one, use `local-testing/totp_now.py` (see the accounts file).
- **One browser per account.** Sessions are per browser, so signing in as someone else
  in the same browser replaces the session. For example: platform admin in a normal
  Edge window, Hospital C in an Edge InPrivate window, Hospital A in another browser
  or browser profile. If you open an invitation where someone is already signed in,
  the page says so, and accepting it signs that account out (T11c).
- **Codes are single-use.** Each 6-digit code works once. If a code you just used is
  rejected, for example at a step-up right after signing in, wait for the next one.
- **Rate limits.** Sign-in allows 10 attempts per 5 minutes from this computer and per
  email. A "Too many attempts" message means: wait up to 5 minutes.

## 1. Startup

**T01 API health.** Open http://localhost:8000/health.
Expect: JSON with `"status":"ok"`, and `database` and `redis` each `"status":"ok"`.

**T02 Landing page.** Open http://localhost:3000 and scroll to the end.
Expect: on load the screen stays dark, the glass cubes fly in and assemble on the right
(below the text on a phone), and only then do the headline "Federated AI that can
forget.", the buttons and the top bar fade in, with nothing behind the text. While
scrolling, every screen shows its animation first and its text after it has settled
(cards over the cube, text inside the big glass cube, light arcs, star, tunnel, grid,
mosaic, globe); text never stays half-faded when you stop scrolling. The footer badge
says "All systems operational". The texts call the hospitals simulated partitions of
public MedMNIST data.

**T03 Reduced motion (optional).** Turn off Windows Settings > Accessibility > Visual
effects > Animation effects, then reload.
Expect: static pictures instead of the 3D scroll animation; all text still there.
Turn the setting back on afterwards.

**T04 Request access.** On the landing page, click "Request access". First press
"Send request" with empty fields, then fill in Name, Work email, Organization and
"What would you like to evaluate?" and send.
Expect: field errors first (for example "Tell us your name."), then a confirmation.
The request appears in the platform admin's inbox (T09). The form allows 5 sends per
hour from one computer.

## 2. Accounts and sign-in

**T05 Platform admin, first sign-in.** Go to http://localhost:3000/login and enter
the platform admin's email and password from the accounts file.
Expect: an MFA setup page with a QR code and the secret as text. Scan it, enter the
6-digit code, and you land on the overview "Run the federation." with the role label
"Platform admin".

**T06 Wrong password.** Sign out, then sign in with a wrong password.
Expect: an error and no sign-in. Signing in again with the right password asks for an
authenticator code (MFA is now set up, so there is no QR this time).

**T07 Wrong code, then a reload.** At the code step, enter `000000`, then reload the
page.
Expect: an error for the wrong code; after the reload the code step is still there
(it lasts about 5 minutes in that tab), and the correct current code works. Waiting
more than 5 minutes, or opening the code page in a new tab, asks you to sign in again.

**T08 Hospital C admin invitation.** In a second browser, open Hospital C's link
from the accounts file. Try a weak password first (for example 12 times `a`, or one
containing `admin-c`), then a valid one.
Expect: weak passwords are refused with the rule "12-128 characters, at least 5
different characters, and not containing your email name". A valid one takes you to
sign-in; after sign-in you set up MFA (QR), then see "Your hospital's footprint." with
"Signed in for Hospital C (simulated PathMNIST partition)".

**T09 Invitation is one-time.** Open the same Hospital C link again and submit a
valid password.
Expect: an error that the invitation is invalid, expired or already used; no second
account.

**T10 Hospital A admin invitation.** In a third browser, accept Hospital A's link
the same way.
Expect: the hospital dashboard for Hospital A.

**T11 Sign out.** In any browser, open the user menu and sign out, then open
http://localhost:3000/app.
Expect: you are sent to sign-in. Sign in again before continuing.

**T11a The next step is always shown.** Sign in as the platform admin and open the
overview, then do the same as Hospital A.
Expect: a "What to do next" panel at the top, drawn as a flowchart of six icon nodes
(train, invite, request, approve, unlearn, new model), each labelled with who does it
(You, Hospital admin, Automatic). Finished steps carry a green check and the line
behind them fills in; the step to do now pulses, is tagged "Now", and a light runs
along the line into it. The card under the flowchart shows only that step's
sentence and a button to the right page; click another node to read about it, and
"Back to the next step" returns. A "n of 6 done" bar sits top right. With Windows
animation effects off (T03) nothing loops. With the model already trained and both invitations
accepted, the platform admin's next step is "A hospital requests deletion" (Waiting:
done by a hospital admin in their own account) and Hospital A's is "Create a
deletion request". The panel's last line explains that each account needs its own
browser or private window.

**T11b Invite someone from an access request.** As the platform admin open Admin.
Expect: "Access requests" lists your request from T04 with "New · Not invited yet"
and an **Invite** button. Click it: the page scrolls to "Invite someone" with the
email filled in, role Hospital admin and the Hospital field focused. Choose
Hospital B and click "Create invite link". The green box says FedErase does not send
emails, shows the link once, and offers "Copy link" and "Open in my email app" (a
pre-filled message in your own mail app). The request now shows "Invited". The
overview's inbox shows the same status, with "Invite →" on requests not yet invited.

**T11c An invitation opened where the admin is signed in.** Copy the T11b link and
open it in the platform admin's own browser.
Expect: a yellow note "This browser is signed in as ... (Platform admin). Accepting
this invitation signs that account out here...". Choose a password and accept: you
land on Sign in with the new email filled in and "Your account is ready", not on the
admin's dashboard. Sign in, set up MFA, and you see "Signed in for Hospital B".
Sign out, then sign in as the platform admin again (the admin's overview now shows
"Account created" for that access request).

## 3. The trained model (already trained for you)

**T12 Platform admin overview.**
Expect, below "What to do next":
- Active global model: **v0**, strategy fedavg, test accuracy **76.8%**.
- Approval inbox: "Nothing to approve".
- Original vs unlearned vs retrained: "No finished deletions yet".
- Hospitals and invitations: one row per hospital (Hospital A, B, C) with an
  "admins" chip; Hospital C and A show "1 admin" after T08 and T10.
- Access-request inbox: your request from T04, with a status chip.
- There is no Jobs card and no Audit chain card on this page (they live under Jobs
  and Audit).

**T13 Models page.**
Expect: a card for v0 ("trained by FedAvg", Active, 76.8% with a bar) and, under
"What the models learn from", the PathMNIST gallery: nine tissue classes, three real
example images each (from the public test split), a share bar per class.
"Show the numbers" opens the table with the weights SHA-256.

**T14 Contribution history (hospital dashboards).**
Expect:
- Hospital C: **6 rows**, rounds **3 to 8** (Hospital C joined at round 3), 5,750
  samples, weight 0.287, status "Stored".
- Hospital A: **8 rows**, rounds 1 to 8, 7,124 samples, weight 0.356, status "Stored".

**T15 Tenant isolation.** As Hospital A:
- the menu has no Admin; open http://localhost:3000/app/admin;
- open Deletions and Audit.

Expect: the admin page says "This section isn't available for your role". Deletions
and Audit show only Hospital A's own records; Hospital C's records never appear.

## 4. Deletion workflow: a rejected request (Hospital A)

**T16 Create and submit.** As Hospital A: Deletions, enter a Reason, "Create draft",
then "Submit for approval".
Expect: the draft appears; submitting opens a step-up dialog (password and a fresh
code). After it the request is "Submitted".

**T17 Step-up with a wrong code (optional).** Before T16's step-up, enter a wrong code.
Expect: an error; the request stays a draft until a correct step-up.

**T18 Reject.** As the platform admin, the overview's Approval inbox shows Hospital
A's request. Open Deletions, add an optional note and click "Reject".
Expect: status "Rejected"; no unlearning job is created (Jobs still shows only the
training job). Hospital A sees "Rejected". No step-up is needed to reject.

## 5. Deletion workflow: the real deletion (Hospital C)

**T19 Create and submit.** As Hospital C: Deletions, enter a Reason, "Create draft",
"Submit for approval", then complete the step-up.
Expect: status "Submitted".

**T20 Approve.** As the platform admin: Deletions, Hospital C's request, "Approve and
start unlearning", then complete the step-up.
Expect: the status moves to Approved, then Running, and a link "Watch the unlearning
live in the Theater" appears. Open it right away; the job takes about 5-6 minutes.

## 6. Unlearning Theater, live

**T21 Watch it live.** Keep the Theater open. Every step appears in the stepper on
the right with its real timestamp, only when its event arrives; the controls say
"Live · connected" and the header pill says "Running".

| # | Phase (stepper) | What you should see |
|---|---|---|
| 1 | Deletion requested · Submitted after an identity re-check · Approved by a second admin · Unlearning job started | Hospital C's cluster pulses; the request panel shows who and when, with "step-up verified" times and approver `platform-admin@example.org` |
| 2 | Reference retrained without the hospital (round 1 to 8 of 8) | Hospitals A and B pulse each round (about 2-3 minutes). At the end: "reference test 74.4%, original test 76.8%" |
| 3 | Attempt 1 · Policy chose fed_erase | Policy panel: compute 0.60, memory 8 GB, bandwidth 15 Mbps, latency 60 ms, reliability 0.98, battery not reported, hospitals 2; reason codes FIRST_RUNG_FED_ERASE, URGENCY_NORMAL, LOW_BANDWIDTH_COMPRESS; repair rounds (max) 3; compressed uploads yes (float16) |
| 4 | Stored influence loaded | "6 recorded updates, rounds 3, 4, 5, 6, 7, 8"; Hospital C's **21 cubes light up**; a round scrubber in the panel |
| 5 | Calibrated subtraction (11 steps, one per layer group) | C's cubes detach and dissolve; live distance to the reference about 1.01, ending near 0.99; at the end 96.3% of the update energy subtracted, **20 of 21 cubes removed** |
| 6 | Repair: 1 round by the remaining hospitals | A and B pulse with a packet flowing to the model; validation 78.4% (target 71.8%); distance 0.752 |
| 7 | Candidate v1 saved · Verification failed | Red scan sweep. Gauges: **Utility 3.16 pts, threshold 2.00: Fail**; **Forgetting 11.51 pts, threshold 5.00: Fail**; **Canary 0.09 pts, threshold 2.00: Pass**; **Distance 0.752x, threshold 0.500x: Fail**. Candidate test accuracy 71.3%, 51.2% on the hospital's data |
| 8 | Escalated: fed_erase to rollback · Policy chose rollback · Rollback rounds 3 to 8 | The strategy ladder advances; reason codes FAILED_DISTANCE, FAILED_FORGETTING, FAILED_UTILITY, DISTANCE_FAILURE_SKIPS_REPAIR, ESCALATE_ROLLBACK, EXACT_REPLAY_UNCOMPRESSED; C's cubes come back while the model is restored to round 2 and retrained without C |
| 9 | Candidate v2 saved · Verification passed · Promoted v2 | Green scan sweep, every check passes with 0.00; "Promoted v2 (rollback)", **21 of 21 cubes removed**; header pill "Succeeded" |

Result panel (bottom of the page):

| Model | Test acc. | Hospital's data (forgetting) | Distance ratio |
|---|---|---|---|
| Original v0 | 76.8% | 81.0% (+18.2 pts vs ref) | 1.000 (by definition) |
| Unlearned v2 (rollback) | 74.4% | 62.7% (±0.0 pts vs ref) | 0.000 |
| Retrained reference | 74.4% | 62.7% | 0 (it is the reference) |

Also expect: a cost column (seconds, rounds, MB communicated, stored artefacts); the
erasure note "6 records, 12 files overwritten once with random bytes, fsynced and
unlinked" with its caveat about SSDs; and the footer "Approximate unlearning:
measured, not proven." Write down the **State fingerprint** under the playhead.

Why rollback equals the reference here: Hospital C joined at round 3, so restoring the
round-2 checkpoint and replaying rounds 3-8 without C is the same seeded computation as
retraining without C. FedErase was cheaper but did not pass the thresholds, so the
ladder escalated, as designed.

## 7. Unlearning Theater, replay

**T22 Replay matches live.** Reload the Theater page.
Expect: mode "Replay", the playhead at the end (44 / 44 in the acceptance run: 5
workflow records plus 39 job events) and the **same State fingerprint** you wrote
down in T21.

**T23 Playback controls.** Press "Replay" (it plays from the start), then Pause; drag
the slider; use the back and forward buttons; change Speed (1x to 16x); click a step
in the stepper.
Expect: each position shows exactly the steps recorded up to it, never one before its
event; the times shown are the recorded ones; at 16x the gaps shrink but the order
never changes. "Live" is disabled because the job has finished.

**T24 2D view.** Click "2D view".
Expect: a 10x10 grid with the same counts (removed cubes dashed) and the same stepper.
"3D view" switches back. With reduced motion on (T03), the 2D view is used
automatically.

**T25 Charts.** In the subtraction, repair and verification panels, hover a chart,
then open "Show values".
Expect: a crosshair with a tooltip, and a table of the same values.

**T26 Report and audit links.** In the result panel, click "Open the run report",
then "Audit entries (N)".
Expect: the HTML report opens in a frame on the page. The Audit page opens filtered
to this job, request and versions ("Filtered to ... records · Show all").

## 8. Dashboards after the deletion

**T27 Platform admin overview.**
Expect:
- Active model **v2**, strategy rollback, 74.4%.
- "Original vs unlearned vs retrained" shows three column graphs (accuracy,
  forgetting with a dashed "goal = retrained" line, storage), one column per model
  from T21. "Show the numbers" opens a table that adds distance to the retrained
  model, time and communication.
- On the Audit page, "Verify hash chain" says "Chain intact: N entries checked".

**T28 Hospital C overview.**
Expect:
- Versions: v2 rollback **Active** 74.4%, v1 fed erase **Rejected** 71.3%, v0 fedavg
  **Superseded** 76.8%.
- Contribution history: six round squares (R3 to R8), all ticked **erased**
  ("All 6 erased"); "Show the numbers" lists them with the time.
- My deletion requests: **Completed**, with a Theater link.
- My audit trail includes `deletion.completed` and `contributions.deleted`.

**T29 Hospital C's view of the Theater.** As Hospital C, open the Theater from "My
deletion requests".
Expect: the other hospitals appear only as "Other hospital 1" and "Other hospital 2",
with their shares (39.0%, 39.8%). The final fingerprint is the same as the platform
admin's.

**T30 Hospital A cannot open C's Theater.** Copy the Theater address from the
platform admin's browser into Hospital A's browser.
Expect: "Couldn't load this unlearning job" (not found). Hospital A's contributions
are still "Stored".

## 9. Auditor

**T31 Invite an auditor.** As the platform admin: Admin, "Invite someone", Email
`auditor@example.org`, Role auditor, "Create invite link". Copy the link (it is shown
once) and accept it in a browser that is not signed in.
Expect: after accepting and signing in (auditors sign in with a password; MFA is
required only for the two admin roles), the auditor overview shows the read-only
audit log and "Verify hash chain". There is no Admin page and no approve or create
buttons anywhere.

## 9b. Training from the dashboard

**T31a Start training.** As the platform admin open Jobs (or click "Start training"
in the overview's next-step panel on a fresh database).
Expect: a "Train the global model" panel with the run at a glance (PathMNIST ->
3 hospitals -> 8 rounds -> 1 global model, seed 42) and "Start federated training".
Click it: you land on the job's progress page. It shows:
- four steps (Prepare the data, Federated rounds, Check stored updates, Test and
  publish), the current one pulsing, finished ones ticked;
- the federation diagram: the global model on top, the hospitals below. While a
  hospital trains, dots flow down its link; when its update is recorded, a green dot
  flows up and the hospital shows its local accuracy; after each round the server
  shows the new validation accuracy;
- tiles: validation accuracy (with the change since the last round), rounds as a
  ring, time (with "about N left" once a round finished), hospitals and images;
- "Accuracy as it learns": a validation-accuracy line and each hospital's local
  accuracy in the latest round;
- "What the model learns from": the PathMNIST gallery with this run's class shares
  and a bar of how the training images are split across the hospitals;
- "Round-by-round numbers" (collapsed).
Hospital admins see "Your hospital" and "Other hospital n", and only their own
update and share. When it finishes, "The new global model" shows the version, test
accuracy, training time, weights exchanged and storage, with "See it in Models".
Hospital C, whose deletion was completed in section 5, is left out of new training
("1 hospital was left out..."), so this run needs only A and B.

**T31b One training job at a time.** While T31a runs, open Jobs again.
Expect: instead of the start button, "Federated training is under way" with "Watch
training progress". The API refuses a second start with 409 ("a training job is
already queued or running"); `backend/tests/test_api_training.py` covers it.

## 10. Audit and security

**T32 Audit trail of the deletion.** As the platform admin, open Audit.
Expect, first, "Why it matters": four icon cards (who did what, each entry seals the
last, edits get caught, proof for deletions) and the newest five entries drawn as
linked blocks (a solid link means the block's stored `prev_hash` equals the previous
block's hash). Then the entries, in order, entries such as `deletion.created`, `auth.step_up_granted`,
`deletion.submitted`, `deletion.approved`, `deletion.running`,
`job.event.policy.decided`, `job.event.verify.metrics`,
`job.event.escalation.triggered`, `model.version_created`, `model.promoted`,
`contributions.deleted`, `deletion.completed`, `job.event.job.succeeded`. Failed
sign-ins from T06 and T07 are there too.

**T33 Chain verification from the command line (optional).** From `backend/`, with
`POSTGRES_DB` set to the database under test: `python -m federase.cli verify-audit`.
Expect: JSON with `"first_broken": null`, the same result as the button in T27.

**T34 The audit log cannot be edited.** This is covered by the automated test
`backend/tests/test_audit_chain.py::test_update_delete_and_truncate_are_blocked`
(database triggers reject UPDATE, DELETE and TRUNCATE).
Expect: that test passes in T36.

**T35 Rate limiting (do this last).** Sign in with a wrong password 11 times within
5 minutes.
Expect: "Too many attempts. Please wait and try again." Sign-in from this computer
is blocked for up to 5 minutes.

## 11. Automated tests

**T36 Backend.** From `backend/`: `ruff format --check .`, `ruff check .`, `mypy`,
then `pytest` with Postgres and Redis running (`FEDERASE_REQUIRE_SERVICES=1` makes a
missing service a failure instead of a skip).
Expect: 115 files already formatted; "All checks passed!"; "Success: no issues found
in 115 source files"; **292 passed**.

**T37 Frontend.** From `frontend/`: `npm run check`, then `npm run build`.
Expect: "API types match docs/openapi.json", no type or lint errors, **81 passed**
(12 test files), and a successful build.

**T38 End-to-end (optional, needs a disposable database).** From `frontend/`,
`npm run e2e` with the `E2E_*` variables (see `frontend/e2e/README.md`). It runs a
real deletion, so it cannot run on the database you just used for section 5.
Expect: **1 passed** in about 6-7 minutes.
