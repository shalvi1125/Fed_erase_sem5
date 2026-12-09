/**
 * Typed API client (types generated from docs/openapi.json by `npm run gen:api`)
 * and `call()`, which adds the access token, silent refresh on 401, and step-up.
 */
import createClient, { type Middleware } from "openapi-fetch";

import { apiErrorFrom, networkError } from "@/lib/api/errors";
import type { components, paths } from "@/lib/api/schema";
import { getAccessToken, mightHaveSession, refreshSession } from "@/lib/auth/session";
import { clearStepUp, obtainStepUp } from "@/lib/auth/step-up";
import { API_BASE_URL } from "@/lib/env";

export type Schemas = components["schemas"];

export const api = createClient<paths>({ baseUrl: API_BASE_URL, credentials: "include" });

const bearer: Middleware = {
  onRequest({ request }) {
    const token = getAccessToken();
    if (token && !request.headers.has("Authorization")) {
      request.headers.set("Authorization", `Bearer ${token}`);
    }
    return request;
  },
};
api.use(bearer);

interface Outcome<D> {
  data?: D;
  error?: unknown;
  response: Response;
}

export interface CallOptions {
  /** Retry once after a silent refresh when the API says 401 (default true). */
  refreshOn401?: boolean;
  /** Obtain a step-up token before the first attempt (the action always needs one). */
  stepUp?: boolean;
}

/**
 * Run an API request. `run` receives extra headers (e.g. X-Step-Up-Token) and must
 * pass them through, so the request can be repeated after a refresh or step-up.
 */
export async function call<D>(
  run: (headers: Record<string, string>) => Promise<Outcome<D>>,
  options: CallOptions = {},
): Promise<D> {
  const { refreshOn401 = true } = options;
  const headers: Record<string, string> = {};
  const attempt = async (): Promise<Outcome<D>> => {
    try {
      return await run({ ...headers });
    } catch {
      throw networkError();
    }
  };

  if (refreshOn401 && !getAccessToken() && mightHaveSession()) await refreshSession();
  if (options.stepUp) headers["X-Step-Up-Token"] = await obtainStepUp();

  let outcome = await attempt();
  if (outcome.response.status === 401 && refreshOn401) {
    // A failed refresh has already ended the session (status "expired").
    if ((await refreshSession()) !== "ok") throw apiErrorFrom(outcome.response, outcome.error);
    outcome = await attempt();
  }
  if (outcome.response.status === 403 && outcome.response.headers.get("X-Step-Up-Required") === "true") {
    clearStepUp();
    headers["X-Step-Up-Token"] = await obtainStepUp({ force: true });
    outcome = await attempt();
  }
  if (!outcome.response.ok || outcome.error !== undefined) {
    throw apiErrorFrom(outcome.response, outcome.error);
  }
  return outcome.data as D;
}
