/**
 * One end-to-end check of the Unlearning Theater against a RUNNING stack: a real
 * deletion request (hospital admin submits with step-up, platform admin approves
 * with step-up) starts a real unlearning job. While it runs, every time the page
 * has applied event N, the steps it shows must be exactly the steps implied by the
 * job's events 1..N in the database: each phase appears when its event arrives and
 * never before. Afterwards the same job is replayed (scrubbed to each live frame,
 * walked event by event, played, and loaded fresh) and must reach the same states,
 * by fingerprint, at the same positions.
 *
 * Needs: API with job runner + web app, a trained model that includes the
 * hospital, and the accounts below. Set E2E_FRAMES_DIR to keep a frame per phase.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";

import { type APIRequestContext, expect, type Page, request, test } from "@playwright/test";

import { CodeClock } from "./totp";

const API = process.env.E2E_API_URL ?? "http://localhost:8000";
const FRAMES = process.env.E2E_FRAMES_DIR;

interface Account {
  email: string;
  password: string;
  totp: string;
}

function account(prefix: string): Account | null {
  const email = process.env[`${prefix}_EMAIL`];
  const password = process.env[`${prefix}_PASSWORD`];
  const totp = process.env[`${prefix}_TOTP_SECRET`];
  return email && password && totp ? { email, password, totp } : null;
}

const admin = account("E2E_ADMIN");
const hospital = account("E2E_HOSPITAL");

interface JobEvent {
  id: number;
  type: string;
  ts: string;
}

interface View {
  lastSeq: number;
  position: number;
  total: number;
  fingerprint: string;
  phase: string;
  mode: string;
  dissolved: number;
  steps: string[];
}

interface Frame {
  index: number;
  newSteps: string[];
  view: View;
  /** Wall-clock delay between the event's recorded time and the page showing it. */
  lagMs: number;
}

/** The stepper ids a correct page shows after applying `events` (an independent re-statement of the spec). */
function expectedSteps(events: readonly JobEvent[]): string[] {
  const ids = new Set(["created", "submitted", "approved"]);
  let attempt = 0;
  for (const e of events) {
    if (e.type === "job.started") ids.add("started");
    else if (e.type === "reference.round" || e.type === "reference.ready" || e.type === "verify.baseline") ids.add("reference");
    else if (e.type === "policy.decided") ids.add(`policy-${(attempt += 1)}`);
    else if (e.type === "unlearn.influence_loaded") ids.add(`influence-${attempt}`);
    else if (e.type === "unlearn.step") ids.add(`subtract-${attempt}`);
    else if (e.type === "repair.round") ids.add(`repair-${attempt}`);
    else if (e.type === "rollback.round") ids.add(`rollback-${attempt}`);
    else if (e.type === "model.version_created") ids.add(`version-${attempt}`);
    else if (e.type === "verify.metrics") ids.add(`verify-${attempt}`);
    else if (e.type === "escalation.triggered") ids.add(`escalation-${attempt}`);
    else if (e.type === "job.succeeded" || e.type === "job.failed") ids.add("result");
  }
  return [...ids].sort();
}

/** Before any job event only workflow records can show; after one, exactly the steps its events imply. */
function expectConsistent(v: View, events: readonly JobEvent[]) {
  if (v.lastSeq === 0) {
    for (const id of v.steps) expect(["created", "submitted", "approved"], `step ${id} before any event`).toContain(id);
  } else {
    expect(v.steps, `steps after event ${v.lastSeq}`).toEqual(expectedSteps(events.filter((e) => e.id <= v.lastSeq)));
  }
}

async function view(page: Page): Promise<View | null> {
  return page.evaluate(() => {
    const root = document.querySelector<HTMLElement>("[data-theater]");
    if (!root) return null;
    const steps = [...document.querySelectorAll<HTMLElement>("[data-step]")]
      .map((el) => el.dataset.step ?? "")
      .filter((id) => id && id !== "waiting")
      .sort();
    const d = root.dataset;
    return {
      lastSeq: Number(d.lastSeq),
      position: Number(d.position),
      total: Number(d.total),
      fingerprint: d.fingerprint ?? "",
      phase: d.phase ?? "",
      mode: d.mode ?? "",
      dissolved: Number(d.dissolved),
      steps,
    };
  });
}

const bearer = (token: string) => ({ Authorization: `Bearer ${token}` });

async function apiLogin(api: APIRequestContext, who: Account, name: string, clock: CodeClock): Promise<string> {
  const login = await api.post("/auth/login", { data: { email: who.email, password: who.password } });
  expect(login.status(), "login").toBe(200);
  const body = (await login.json()) as { status: string; mfa_token: string | null; session: { access_token: string } | null };
  if (body.status === "authenticated" && body.session) return body.session.access_token;
  expect(body.status, "account must have MFA enrolled").toBe("mfa_required");
  const verify = await api.post("/auth/mfa/verify", { data: { mfa_token: body.mfa_token, code: await clock.next(name, who.totp) } });
  expect(verify.status(), "mfa verify").toBe(200);
  return ((await verify.json()) as { access_token: string }).access_token;
}

async function stepUp(api: APIRequestContext, token: string, who: Account, name: string, clock: CodeClock): Promise<string> {
  const response = await api.post("/auth/step-up", {
    headers: bearer(token),
    data: { password: who.password, code: await clock.next(name, who.totp) },
  });
  expect(response.status(), "step-up").toBe(200);
  return ((await response.json()) as { step_up_token: string }).step_up_token;
}

async function history(api: APIRequestContext, token: string, jobId: string, upTo: number): Promise<JobEvent[]> {
  const all: JobEvent[] = [];
  let after = 0;
  while (after < upTo) {
    const response = await api.get(`/jobs/${jobId}/events/history`, { headers: bearer(token), params: { after } });
    expect(response.status(), "history").toBe(200);
    const page = (await response.json()) as JobEvent[];
    if (page.length === 0) break;
    all.push(...page);
    after = page.at(-1)?.id ?? upTo;
  }
  return all.filter((e) => e.id <= upTo);
}

async function capture(page: Page, name: string) {
  if (!FRAMES) return;
  mkdirSync(FRAMES, { recursive: true });
  await page.screenshot({ path: path.join(FRAMES, `${name}.png`) });
}

/** The newest phase panel (below the fold), then back to the top for the next frame. */
async function capturePanel(page: Page, name: string) {
  if (!FRAMES) return;
  await page.locator("[data-panel]").first().screenshot({ path: path.join(FRAMES, `${name}.png`) });
  await page.evaluate(() => window.scrollTo(0, 0));
}

async function seek(page: Page, position: number) {
  const slider = page.getByLabel("Playhead (event index)");
  await slider.focus();
  const current = Number(await slider.inputValue());
  const key = position > current ? "ArrowRight" : "ArrowLeft";
  for (let k = 0; k < Math.abs(position - current); k += 1) await page.keyboard.press(key);
  await expect(page.locator("[data-theater]")).toHaveAttribute("data-position", String(position));
}

test.skip(!admin || !hospital, "set E2E_ADMIN_* and E2E_HOSPITAL_* (EMAIL, PASSWORD, TOTP_SECRET); see e2e/README.md");

test("a real deletion job renders each phase when its event arrives, and its replay matches", async ({ page, context }) => {
  if (!admin || !hospital) return;
  const clock = new CodeClock();
  const api = await request.newContext({ baseURL: API });

  // 1. The platform admin signs in through the UI (password + TOTP).
  await page.goto("/login");
  await page.getByLabel("Email").fill(admin.email);
  await page.getByLabel("Password").fill(admin.password);
  await page.getByRole("button", { name: "Sign in" }).click();
  await page.waitForURL(/\/login\/mfa/);
  await page.getByLabel("Authenticator code").fill(await clock.next("admin", admin.totp));
  await page.getByRole("button", { name: "Verify and continue" }).click();
  await page.waitForURL(/\/app(\/|$)/);

  // The admin's API token comes from the browser session's own refresh cookie.
  const adminToken = async () => {
    const csrf = (await context.cookies(API)).find((c) => c.name === "federase_csrf")?.value ?? "";
    const response = await context.request.post(`${API}/auth/refresh`, { headers: { "X-CSRF-Token": decodeURIComponent(csrf) } });
    expect(response.status(), "refresh").toBe(200);
    return ((await response.json()) as { access_token: string }).access_token;
  };

  // 2. The hospital admin requests deletion and submits it with step-up.
  const hospitalToken = await apiLogin(api, hospital, "hospital", clock);
  const created = await api.post("/deletion-requests", {
    headers: bearer(hospitalToken),
    data: { reason: "End-to-end check: withdraw this hospital's data from the global model." },
  });
  expect(created.status(), "create deletion request").toBe(201);
  const requestId = ((await created.json()) as { id: string }).id;
  const hospitalStep = await stepUp(api, hospitalToken, hospital, "hospital", clock);
  const submitted = await api.post(`/deletion-requests/${requestId}/submit`, { headers: { ...bearer(hospitalToken), "X-Step-Up-Token": hospitalStep } });
  expect(submitted.status(), "submit").toBe(200);

  // 3. The platform admin approves with step-up; that queues the unlearning job.
  let token = await adminToken();
  let tokenAt = Date.now();
  const adminStep = await stepUp(api, token, admin, "admin", clock);
  const approved = await api.post(`/deletion-requests/${requestId}/approve`, {
    headers: { ...bearer(token), "X-Step-Up-Token": adminStep },
    data: { note: "Approved by the end-to-end check." },
  });
  expect(approved.status(), "approve").toBe(200);
  const jobId = ((await approved.json()) as { unlearn_job_id: string | null }).unlearn_job_id;
  expect(jobId, "approval queues an unlearning job").toBeTruthy();
  if (!jobId) return;

  // 4. Live: follow the job; at every sync point the page shows exactly the steps of the events it has applied.
  await page.goto(`/unlearning/${jobId}`);
  const root = page.locator("[data-theater]");
  await expect(root).toHaveAttribute("data-mode", "live");
  const frames: Frame[] = [];
  const seen = new Set<string>();
  let events: JobEvent[] = [];
  let last: View | null = null;
  const deadline = Date.now() + 28 * 60_000;
  for (;;) {
    expect(Date.now(), "the job finishes in time").toBeLessThan(deadline);
    const v = await view(page);
    if (v) {
      if (Date.now() - tokenAt > 7 * 60_000) {
        token = await adminToken();
        tokenAt = Date.now();
      }
      events = await history(api, token, jobId, v.lastSeq);
      expect(v.steps, `steps after event ${v.lastSeq}`).toEqual(expectedSteps(events));
      const fresh = v.steps.filter((id) => !seen.has(id));
      if (fresh.length) {
        fresh.forEach((id) => seen.add(id));
        const newest = events.at(-1);
        const frame = { index: frames.length, newSteps: fresh, view: v, lagMs: newest ? Date.now() - Date.parse(newest.ts) : 0 };
        frames.push(frame);
        await capture(page, `live-${String(frame.index).padStart(2, "0")}-${fresh.join("+")}`);
      }
      last = v;
      if (events.some((e) => e.type === "job.succeeded" || e.type === "job.failed")) break;
    }
    await page.waitForTimeout(400);
  }
  expect(last).not.toBeNull();
  if (!last) return;
  const final = last;
  // Every phase a deletion goes through was shown live.
  for (const id of ["started", "reference", "policy-1", "verify-1", "result"]) expect(seen, id).toContain(id);

  // 5. Replay, scrubbed: each live frame's position reproduces the same state.
  await expect(root).toHaveAttribute("data-mode", "replay");
  for (const frame of frames) {
    await seek(page, frame.view.position);
    const v = await view(page);
    expect(v?.fingerprint, `fingerprint at ${frame.view.position}`).toBe(frame.view.fingerprint);
    expect(v?.steps).toEqual(frame.view.steps);
    expect(v?.dissolved).toBe(frame.view.dissolved);
    await capture(page, `replay-${String(frame.index).padStart(2, "0")}-${frame.newSteps.join("+")}`);
  }

  // 6. Replay, walked one event at a time from the start: at every position the steps
  //    match the events applied so far; one frame per phase as it first appears.
  const phaseFrames: { steps: string[]; position: number; lastSeq: number; fingerprint: string }[] = [];
  await seek(page, 0);
  const walked = new Set<string>();
  for (let position = 1; position <= final.total; position += 1) {
    await page.keyboard.press("ArrowRight");
    await expect(root).toHaveAttribute("data-position", String(position));
    const v = await view(page);
    if (!v) throw new Error("theater root disappeared");
    expectConsistent(v, events);
    const fresh = v.steps.filter((id) => !walked.has(id));
    if (fresh.length) {
      fresh.forEach((id) => walked.add(id));
      phaseFrames.push({ steps: fresh, position, lastSeq: v.lastSeq, fingerprint: v.fingerprint });
      await page.waitForTimeout(900); // let the scene show the phase's transition
      const name = `phase-${String(phaseFrames.length - 1).padStart(2, "0")}-${fresh.join("+")}`;
      await capture(page, name);
      await capturePanel(page, `${name}-panel`);
    }
  }
  expect(await view(page).then((v) => v?.fingerprint)).toBe(final.fingerprint);

  // 7. Replay, played at 16x from the start: the playhead advances on its own and never shows a step early.
  await page.getByLabel("Speed").selectOption("16");
  await page.getByRole("button", { name: "Replay", exact: true }).click();
  let previous = 0;
  for (let k = 0; k < 30; k += 1) {
    await page.waitForTimeout(150);
    const v = await view(page);
    if (!v) continue;
    expect(v.position).toBeGreaterThanOrEqual(previous);
    previous = v.position;
    expectConsistent(v, events);
  }
  expect(previous, "playback advanced").toBeGreaterThan(5);
  const pause = page.getByRole("button", { name: "Pause" });
  if (await pause.isVisible()) await pause.click();

  // 8. A fresh load replays from the database alone and ends on the live run's final state.
  await page.reload();
  await expect(root).toHaveAttribute("data-mode", "replay");
  await expect(root).toHaveAttribute("data-position", String(final.total));
  await expect(root).toHaveAttribute("data-fingerprint", final.fingerprint);

  const summary = {
    jobId,
    requestId,
    events: events.length,
    finalFingerprint: final.fingerprint,
    liveFrames: frames.map((f) => ({ steps: f.newSteps, position: f.view.position, lastSeq: f.view.lastSeq, fingerprint: f.view.fingerprint, lagMs: f.lagMs })),
    phaseFrames,
  };
  if (FRAMES) writeFileSync(path.join(FRAMES, "summary.json"), JSON.stringify(summary, null, 2));
  test.info().annotations.push({ type: "theater", description: JSON.stringify(summary) });
});
