import Link from "next/link";
import type { AnchorHTMLAttributes, ButtonHTMLAttributes, ReactNode } from "react";

type Variant = "primary" | "ghost" | "light" | "danger";
type Size = "sm" | "md" | "lg";

const VARIANTS: Record<Variant, string> = {
  // Reference "Sign up": saturated blue pill with an outer glow and a bright rim.
  primary:
    "bg-[linear-gradient(180deg,#3d6bff,#1f3fff)] text-text shadow-[0_0_0_1px_rgb(150_190_255/0.55)_inset,0_0_22px_rgb(79_139_255/0.55),0_0_60px_rgb(31_63_255/0.3)] hover:shadow-[0_0_0_1px_rgb(190_220_255/0.8)_inset,0_0_28px_rgb(111_183_255/0.75),0_0_80px_rgb(31_63_255/0.45)]",
  // Reference "Log in": dark glass pill with a thin light border.
  ghost:
    "bg-ink-850/60 text-text border border-line-strong backdrop-blur-md hover:border-glow-300/70 hover:shadow-glow-soft",
  // Reference "Contact us": pale pearl pill.
  light:
    "bg-pearl text-ink-900 shadow-[0_0_24px_rgb(208_223_244/0.35)] hover:bg-white hover:shadow-[0_0_32px_rgb(208_223_244/0.55)]",
  danger:
    "bg-danger/15 text-danger border border-danger/40 hover:bg-danger/25",
};

const SIZES: Record<Size, string> = {
  sm: "h-8 px-3.5 text-[13px] gap-1.5",
  md: "h-10 px-5 text-sm gap-2",
  lg: "h-12 px-7 text-[15px] gap-2.5",
};

export function buttonClass(variant: Variant = "primary", size: Size = "md", extra = ""): string {
  return [
    "inline-flex select-none items-center justify-center rounded-full font-medium whitespace-nowrap",
    "transition-[box-shadow,background-color,border-color,color,opacity] duration-300 ease-out",
    "disabled:pointer-events-none disabled:opacity-50",
    VARIANTS[variant],
    SIZES[size],
    extra,
  ].join(" ");
}

interface Common {
  variant?: Variant;
  size?: Size;
  children: ReactNode;
}

export function Button({
  variant,
  size,
  className = "",
  type = "button",
  ...props
}: Common & ButtonHTMLAttributes<HTMLButtonElement>) {
  return <button type={type} className={buttonClass(variant, size, className)} {...props} />;
}

export function ButtonLink({
  variant,
  size,
  className = "",
  href,
  ...props
}: Common & AnchorHTMLAttributes<HTMLAnchorElement> & { href: string }) {
  const external = /^https?:/.test(href);
  if (external) {
    return (
      <a href={href} rel="noreferrer noopener" target="_blank" className={buttonClass(variant, size, className)} {...props} />
    );
  }
  return <Link href={href} className={buttonClass(variant, size, className)} {...props} />;
}
