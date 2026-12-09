import { cleanup } from "@testing-library/react";
import { afterEach } from "vitest";

import { testFetch } from "./fetch";

// Installed before any test module loads, so openapi-fetch captures it too.
globalThis.fetch = testFetch as typeof fetch;

afterEach(() => cleanup());
