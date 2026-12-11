/**
 * Every app page loads cleanly for each admin role against a RUNNING stack, and the
 * sign-in code step survives a reload of the code page. Read-only: it signs in,
 * looks, and changes nothing, so it is safe on any stack.
 *
 * Needs the same accounts as theater.spec.ts (see README); skipped without them.
 */
import { expect, type Page, test } from "@playwright/test";

import { CodeClock } from "./totp";

const API = process.env.E2E_API_URL ?? "http://localhost:8000";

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

const roles = [
  { name: "platform admin", key: "admin", account: account("E2E_ADMIN"), pages: ["/app", "/app/models", "/app/jobs", "/app/deletions", "/app/audit", "/app/admin"] },
  { name: "hospital admin", key: "hospital", account: account("E2E_HOSPITAL"), pages: ["/app", "/app/models", "/app/jobs", "/app/deletions", "/app/audit"] },
] as const;

const clock = new CodeClock();

/** Everything that would show the user an error, collected while the page is used. */
function watch(page: Page): string[] {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(`uncaught: ${error.message}`));
  page.on("console", (message) => {
    // Failed requests are judged below by status, with their URL.
    if (message.type() === "error" && !message.text().startsWith("Failed to load resource")) {
      problems.push(`console: ${message.text()}`);
    }
  });
  page.on("response", (response) => {
    const url = response.url();
    if (!url.startsWith(API)) return;
    const status = response.status();
    // A 401 from refresh is how a signed-out page learns there is no session.
    if (status >= 500 || (status >= 400 && !(status === 401 && url.endsWith("/auth/refresh")))) {
      problems.push(`${status} ${response.request().method()} ${url.slice(API.length)}`);
    }
  });
  page.on("requestfailed", (request) => {
    const failure = request.failure()?.errorText ?? "";
    // Navigation cancels in-flight fetches and event streams; that is not an error.
    if (request.url().startsWith(API) && !failure.includes("ERR_ABORTED")) {
      problems.push(`failed: ${request.method()} ${request.url().slice(API.length)} (${failure})`);
    }
  });
  return problems;
}

async function settle(page: Page): Promise<void> {
  await page.waitForLoadState("domcontentloaded");
  // Live job pages hold an event stream open, so network idle may never come.
  await page.waitForLoadState("networkidle", { timeout: 8_000 }).catch(() => undefined);
  await page.waitForTimeout(800);
}

async function expectNoErrorPanel(page: Page, where: string): Promise<void> {
  for (const text of ["Couldn't load this", "Application error", "This sign-in step has expired"]) {
    expect(await page.getByText(text).count(), `${where}: "${text}" on the page`).toBe(0);
  }
}

for (const role of roles) {
  test(`${role.name}: sign-in survives a reload of the code page, and every page loads cleanly`, async ({ page }) => {
    const who = role.account;
    test.skip(!who, "E2E accounts not set");
    if (!who) return;
    const problems = watch(page);

    await page.goto("/login");
    await page.getByLabel("Email").fill(who.email);
    await page.getByLabel("Password").fill(who.password);
    await page.getByRole("button", { name: "Sign in" }).click();
    await page.waitForURL(/\/login\/mfa/);
    // A reload (or a new deployment's hard navigation) must keep the code step.
    await page.reload();
    await expect(page.getByLabel("Authenticator code")).toBeVisible();
    await page.getByLabel("Authenticator code").fill(await clock.next(role.key, who.totp));
    await page.getByRole("button", { name: "Verify and continue" }).click();
    await page.waitForURL(/\/app(\/|$)/);

    const visited: string[] = [];
    for (const path of role.pages) {
      await page.goto(path);
      await settle(page);
      await expect(page.locator("main h1").first()).toBeVisible();
      await expectNoErrorPanel(page, path);
      visited.push(path);
    }

    // One job's progress page and one deletion's Theater, if the stack has them.
    await page.goto("/app/jobs");
    await settle(page);
    const hrefs = await page.locator("a[href]").evaluateAll((links) => links.map((a) => a.getAttribute("href") ?? ""));
    const job = hrefs.find((href) => /^\/app\/jobs\/[^/]+$/.test(href));
    const theater = hrefs.find((href) => /^\/unlearning\/[^/]+$/.test(href));
    for (const path of [job, theater]) {
      if (!path) continue;
      await page.goto(path);
      await settle(page);
      await expectNoErrorPanel(page, path);
      visited.push(path);
    }

    expect(visited.length).toBeGreaterThanOrEqual(role.pages.length);
    expect(problems, `problems seen on ${visited.join(", ")}`).toEqual([]);
  });
}
