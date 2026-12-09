import type { HTMLAttributes, ReactNode } from "react";

/** Frosted-glass surface with a thin light border (reference cards). */
export function GlassCard({
  className = "",
  children,
  ...props
}: HTMLAttributes<HTMLDivElement> & { children: ReactNode }) {
  return (
    <div className={`glass rounded-[var(--radius-glass)] ${className}`} {...props}>
      {children}
    </div>
  );
}

/** Small pill label above headlines ("· Introducing ..." in the reference). */
export function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <span className="glass inline-flex items-center gap-2 rounded-full px-3 py-1 text-[12px] text-text-muted">
      <span className="h-1 w-1 rounded-full bg-glow-300 shadow-[0_0_8px_#6fb7ff]" aria-hidden />
      {children}
    </span>
  );
}

/**
 * A headline with exactly one italic-serif accent word.
 * `before` and `after` are plain sans; `accent` is the serif word.
 */
export function Headline({
  before,
  accent,
  after = "",
  as: Tag = "h2",
  className = "",
}: {
  before: string;
  accent: string;
  after?: string;
  as?: "h1" | "h2" | "h3";
  className?: string;
}) {
  return (
    <Tag className={`font-normal tracking-[-0.035em] leading-[0.98] text-balance-safe ${className}`}>
      {before} <span className="accent text-glow-100">{accent}</span>
      {after}
    </Tag>
  );
}
