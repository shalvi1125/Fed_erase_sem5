// Fails when src/lib/api/schema.d.ts is stale against docs/openapi.json.
// The backend has the matching guard (a test fails when docs/openapi.json is stale),
// so the chain backend models -> OpenAPI snapshot -> TypeScript types stays in sync.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const dir = mkdtempSync(join(tmpdir(), "federase-api-"));
const fresh = join(dir, "schema.d.ts");
try {
  const cli = join(root, "node_modules", "openapi-typescript", "bin", "cli.js");
  execFileSync(process.execPath, [cli, join(root, "..", "docs", "openapi.json"), "-o", fresh], { stdio: "pipe" });
  const normalise = (text) => text.replace(/\r\n/g, "\n");
  const current = normalise(readFileSync(join(root, "src", "lib", "api", "schema.d.ts"), "utf8"));
  if (normalise(readFileSync(fresh, "utf8")) !== current) {
    console.error("src/lib/api/schema.d.ts is stale: run `npm run gen:api` and commit the result.");
    process.exit(1);
  }
  console.log("API types match docs/openapi.json");
} finally {
  rmSync(dir, { recursive: true, force: true });
}
