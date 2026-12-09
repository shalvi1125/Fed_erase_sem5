import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Session expired" };

/** Server segment that only sets the tab title; the page itself is a client component. */
export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
