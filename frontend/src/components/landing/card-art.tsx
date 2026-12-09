/** Line illustrations for the three feature cards (original artwork, decorative). */

const STROKE = { stroke: "currentColor", strokeWidth: 1.2, fill: "none", strokeLinecap: "round", strokeLinejoin: "round" } as const;

function Grid() {
  return (
    <g opacity={0.22}>
      {[20, 50, 80, 110, 140].map((x) => (
        <line key={`v${x}`} x1={x} y1={8} x2={x} y2={112} {...STROKE} />
      ))}
      {[20, 50, 80, 110].map((y) => (
        <line key={`h${y}`} x1={8} y1={y} x2={152} y2={y} {...STROKE} />
      ))}
    </g>
  );
}

/** Three sites connected to one central model. */
export function FederationArt() {
  const sites = [
    [30, 28],
    [132, 34],
    [80, 100],
  ] as const;
  return (
    <svg viewBox="0 0 160 120" className="h-full w-full text-glow-300" aria-hidden>
      <Grid />
      {sites.map(([x, y]) => (
        <g key={`${x}-${y}`}>
          <line x1={x} y1={y} x2={80} y2={58} {...STROKE} strokeDasharray="3 4" />
          <rect x={x - 8} y={y - 8} width={16} height={16} rx={3} {...STROKE} />
        </g>
      ))}
      <circle cx={80} cy={58} r={22} {...STROKE} />
      <path d="M80 44 92 51v14l-12 7-12-7V51z M68 51l12 7 12-7 M80 58v14" {...STROKE} className="text-glow-100" stroke="currentColor" />
    </svg>
  );
}

/** A ledger of per-round updates, each with its hash. */
export function LedgerArt() {
  return (
    <svg viewBox="0 0 160 120" className="h-full w-full text-glow-300" aria-hidden>
      <Grid />
      {[0, 1, 2, 3].map((i) => (
        <g key={i} transform={`translate(${34 + i * 6} ${26 + i * 18})`}>
          <rect width={84} height={14} rx={3} {...STROKE} />
          <line x1={8} y1={7} x2={30} y2={7} {...STROKE} />
          <line x1={40} y1={7} x2={44} y2={7} {...STROKE} />
          <line x1={50} y1={7} x2={54} y2={7} {...STROKE} />
          <line x1={60} y1={7} x2={64} y2={7} {...STROKE} />
        </g>
      ))}
      <circle cx={132} cy={98} r={9} {...STROKE} className="text-glow-100" stroke="currentColor" />
      <path d="m128 98 3 3 5-6" {...STROKE} className="text-glow-100" stroke="currentColor" />
    </svg>
  );
}

/** A cube whose corner dissolves: influence removed on request. */
export function UnlearnArt() {
  return (
    <svg viewBox="0 0 160 120" className="h-full w-full text-glow-300" aria-hidden>
      <Grid />
      <path d="M80 22 112 40v36L80 94 48 76V40z M48 40l32 18 32-18 M80 58v36" {...STROKE} strokeDasharray="120 0" />
      <path d="M112 76 96 85" {...STROKE} strokeDasharray="2 5" />
      {[
        [118, 86, 2.2],
        [126, 92, 1.7],
        [133, 97, 1.3],
        [139, 101, 1],
      ].map(([x, y, r]) => (
        <circle key={x} cx={x} cy={y} r={r} fill="currentColor" className="text-glow-100" />
      ))}
    </svg>
  );
}
