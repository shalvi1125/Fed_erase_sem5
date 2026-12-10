import type { Metadata } from "next";
import type { ReactNode } from "react";

// Absolute: the parent "Jobs" segment sets a plain title, which ends the "%s · FedErase" template.
export const metadata: Metadata = { title: { absolute: "Job progress · FedErase" } };

/** Server segment that only sets the tab title; the page itself is a client component. */
export default function Layout({ children }: { children: ReactNode }) {
  return children;
}
