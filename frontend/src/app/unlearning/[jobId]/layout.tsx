import type { Metadata } from "next";
import type { ReactNode } from "react";

import { AppFrame } from "@/components/app/app-frame";

export const metadata: Metadata = { title: "Unlearning Theater" }; // the root template adds " · FedErase"

/** Server segment: tab title, then the signed-in app shell around the client page. */
export default function Layout({ children }: { children: ReactNode }) {
  return <AppFrame>{children}</AppFrame>;
}
