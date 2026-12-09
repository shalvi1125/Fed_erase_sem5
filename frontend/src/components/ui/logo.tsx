import Link from "next/link";

/** FedErase's own mark: an isometric cube whose front corner dissolves into dots. */
export function LogoMark({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden fill="none">
      <defs>
        <linearGradient id="fe-mark" x1="4" y1="4" x2="28" y2="28" gradientUnits="userSpaceOnUse">
          <stop stopColor="#BFEFFF" />
          <stop offset="1" stopColor="#2F9EFF" />
        </linearGradient>
      </defs>
      <path
        d="M16 3.5 27 9.75v12.5L16 28.5 5 22.25V9.75z"
        stroke="url(#fe-mark)"
        strokeWidth="1.8"
        strokeLinejoin="round"
        strokeDasharray="44 4 2 4 2 40"
      />
      <path d="M5 9.75 16 16l11-6.25M16 16v8" stroke="url(#fe-mark)" strokeWidth="1.8" strokeLinejoin="round" />
      <circle cx="16" cy="27" r="1.1" fill="#6FB7FF" />
      <circle cx="12.4" cy="25" r="0.9" fill="#6FB7FF" opacity="0.7" />
      <circle cx="9.6" cy="23.4" r="0.7" fill="#6FB7FF" opacity="0.45" />
    </svg>
  );
}

export function Logo({ href = "/" }: { href?: string }) {
  return (
    <Link href={href} className="group inline-flex items-center gap-2 text-[17px] font-medium tracking-tight text-text">
      <LogoMark />
      <span>
        Fed<span className="accent text-[19px] text-glow-100">Erase</span>
      </span>
      <span className="sr-only">home</span>
    </Link>
  );
}
