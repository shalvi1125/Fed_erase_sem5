"use client";

import type { ReactNode } from "react";

import { AppShell } from "./app-shell";
import { RequireAuth } from "./require-auth";

/** Client boundary for /app: restore the session, then render the shell for that user. */
export function AppFrame({ children }: { children: ReactNode }) {
  return <RequireAuth>{(user) => <AppShell user={user}>{children}</AppShell>}</RequireAuth>;
}
