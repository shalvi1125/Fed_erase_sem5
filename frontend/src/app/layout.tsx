import "./globals.css";

import type { Metadata, Viewport } from "next";
import { Instrument_Serif, Inter_Tight } from "next/font/google";
import type { ReactNode } from "react";

import { Providers } from "./providers";

// Neo-grotesque sans for everything, plus one italic serif accent word per headline.
const sans = Inter_Tight({ subsets: ["latin"], variable: "--font-inter-tight", display: "swap" });
const serif = Instrument_Serif({
  subsets: ["latin"],
  weight: "400",
  style: ["normal", "italic"],
  variable: "--font-instrument-serif",
  display: "swap",
});

export const metadata: Metadata = {
  title: { default: "FedErase: federated AI that can forget", template: "%s · FedErase" },
  description:
    "Research prototype for resource-adaptive federated unlearning on simulated hospitals (public, de-identified MedMNIST data).",
  robots: { index: false, follow: false },
};

export const viewport: Viewport = { themeColor: "#000312", colorScheme: "dark" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`}>
      <body>
        <a
          href="#main"
          className="sr-only z-[100] rounded-full bg-pearl px-4 py-2 text-ink-900 focus:not-sr-only focus:fixed focus:top-3 focus:left-3"
        >
          Skip to content
        </a>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
