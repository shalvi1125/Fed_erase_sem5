import type { Metadata } from "next";
import type { ReactNode } from "react";

export const metadata: Metadata = { title: "Set up two-step sign-in" };

/** Server segment that only sets the tab title; the page itself is a client component. */
export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
