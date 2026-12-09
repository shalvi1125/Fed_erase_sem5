/** A fetch stand-in for tests: every request goes to the current handler and is recorded. */
type Handler = (request: Request) => Response | Promise<Response>;

let handler: Handler = (request) => {
  throw new Error(`unexpected fetch: ${request.method} ${request.url}`);
};

export const requests: Request[] = [];

export function mockFetch(next: Handler): void {
  handler = next;
  requests.length = 0;
}

export async function testFetch(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  requests.push(request.clone());
  return handler(request);
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export const session = (overrides: Partial<{ expires_in: number; access_token: string }> = {}) => ({
  access_token: overrides.access_token ?? "access-1",
  token_type: "bearer",
  expires_in: overrides.expires_in ?? 600,
  csrf_token: "csrf-1",
  user: { id: "u1", email: "admin@example.test", role: "platform_admin", hospital_id: null, mfa_enabled: true },
});
