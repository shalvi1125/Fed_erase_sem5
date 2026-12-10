"use client";

import { motion } from "framer-motion";

import { percent } from "@/components/app/ui";
import { Check, Hospital, Sigma } from "@/components/ui/icons";
import type { FederationFrame, FederationNode, NodeState, ServerState } from "@/lib/training";

const SERVER_TEXT: Record<ServerState, string> = {
  idle: "Waiting to start",
  preparing: "Loading the data",
  collecting: "Collecting updates",
  averaged: "Averaged the updates",
  final: "Training finished",
};

function nodeText(node: FederationNode): string {
  if (node.state === "training") return "Training on its own images…";
  if (node.state === "sent") return node.trainAccuracy === null ? "Update sent" : `Update sent · ${percent(node.trainAccuracy)} local acc.`;
  if (node.state === "absent") return node.joinRound !== null ? `Joins in round ${node.joinRound}` : "Not in this round";
  return node.numSamples !== null ? `${node.numSamples.toLocaleString()} images` : "Ready";
}

const NODE_TONE: Record<NodeState, string> = {
  idle: "border-line-strong bg-ink-900/60 text-text-muted",
  training: "border-glow-300/70 bg-blue-700/25 text-glow-100",
  sent: "border-success/50 bg-success/10 text-success",
  absent: "border-line bg-ink-900/30 text-text-dim opacity-60",
};

const LINE: Record<NodeState, string> = {
  idle: "stroke-[rgb(168_196_255/0.18)]",
  training: "stroke-[rgb(111_183_255/0.55)]",
  sent: "stroke-[rgb(92_242_181/0.55)]",
  absent: "stroke-[rgb(168_196_255/0.10)]",
};

/**
 * The global model on top, the hospitals below, one link each. While a hospital
 * trains, the global weights flow down its link; when its update is recorded a
 * packet flows back up; after aggregation the server shows the new validation
 * accuracy. Every state comes from a recorded event (see `federationFrame`).
 */
export function FederationLive({
  frame,
  total,
  label,
  still,
}: {
  frame: FederationFrame;
  total: number | null;
  label: (clientId: string) => string;
  still: boolean;
}) {
  const n = Math.max(frame.nodes.length, 1);
  const x = (i: number) => ((i + 0.5) / n) * 100;
  const busy = frame.server === "collecting" || frame.server === "preparing";
  return (
    <div className="relative" data-federation={frame.server} data-round={frame.round ?? ""}>
      <div className="flex flex-col items-center text-center">
        <div className="relative">
          {busy && !still ? (
            <motion.span
              aria-hidden
              data-loop="server"
              className="absolute -inset-2 rounded-full border border-glow-300/60"
              animate={{ scale: [1, 1.35], opacity: [0.7, 0] }}
              transition={{ duration: 1.8, repeat: Infinity, ease: "easeOut" }}
            />
          ) : null}
          <motion.span
            key={`avg-${frame.round}-${frame.server}`}
            initial={frame.server === "averaged" && !still ? { scale: 1.25 } : false}
            animate={{ scale: 1 }}
            transition={{ type: "spring", stiffness: 300, damping: 14 }}
            className={`relative flex h-16 w-16 items-center justify-center rounded-full border ${
              frame.server === "final" ? "border-success/60 bg-success/10 text-success" : "border-glow-300/70 bg-blue-700/30 text-glow-100 shadow-[0_0_30px_rgb(79_139_255/0.45)]"
            }`}
          >
            <Sigma size={26} />
          </motion.span>
        </div>
        <p className="mt-2 text-[13.5px] text-text">
          Global model{frame.round !== null ? <span className="text-text-dim"> · round {frame.round}{total ? ` of ${total}` : ""}</span> : null}
        </p>
        <p className="text-[12px] text-text-muted">
          {SERVER_TEXT[frame.server]}
          {frame.valAccuracy !== null && frame.server !== "preparing" ? (
            <span className="text-glow-100"> · {percent(frame.valAccuracy)} on validation</span>
          ) : null}
        </p>
      </div>

      <div className="relative mx-auto h-20 sm:h-24" aria-hidden>
        <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="absolute inset-0 h-full w-full">
          {frame.nodes.map((node, i) => (
            <line
              key={node.clientId}
              x1={50}
              y1={0}
              x2={x(i)}
              y2={100}
              strokeWidth={2}
              vectorEffect="non-scaling-stroke"
              strokeDasharray={node.state === "absent" ? "3 5" : undefined}
              className={LINE[node.state]}
            />
          ))}
        </svg>
        {still
          ? null
          : frame.nodes.map((node, i) =>
              node.state === "training" ? (
                <motion.span
                  key={`down-${frame.round}-${node.clientId}`}
                  data-loop="down"
                  className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-glow-100 shadow-[0_0_12px_3px_rgb(111_183_255/0.8)]"
                  initial={{ left: "50%", top: "0%", opacity: 0 }}
                  animate={{ left: ["50%", `${x(i)}%`], top: ["0%", "100%"], opacity: [0, 1, 1, 0] }}
                  transition={{ duration: 1.6, repeat: Infinity, ease: "easeInOut", delay: i * 0.25 }}
                />
              ) : node.state === "sent" && frame.server === "collecting" ? (
                <motion.span
                  key={`up-${frame.round}-${node.clientId}`}
                  data-loop="up"
                  className="absolute h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-success shadow-[0_0_12px_3px_rgb(92_242_181/0.7)]"
                  initial={{ left: `${x(i)}%`, top: "100%", opacity: 0 }}
                  animate={{ left: [`${x(i)}%`, "50%"], top: ["100%", "0%"], opacity: [0, 1, 1, 0] }}
                  transition={{ duration: 1.4, repeat: Infinity, repeatDelay: 0.6, ease: "easeInOut" }}
                />
              ) : null,
            )}
      </div>

      <ol className="grid gap-2" style={{ gridTemplateColumns: `repeat(${n}, minmax(0, 1fr))` }}>
        {frame.nodes.map((node) => (
          <li key={node.clientId} className="flex flex-col items-center text-center" data-node={node.state}>
            <span className={`relative flex h-12 w-12 items-center justify-center rounded-2xl border transition-colors ${NODE_TONE[node.state]}`}>
              {node.state === "training" && !still ? (
                <motion.span
                  aria-hidden
                  data-loop="spin"
                  className="absolute -inset-[4px] rounded-[18px] border-2 border-dashed border-glow-300/60"
                  animate={{ rotate: 360 }}
                  transition={{ duration: 6, repeat: Infinity, ease: "linear" }}
                />
              ) : null}
              <Hospital size={22} />
              {node.state === "sent" ? (
                <motion.span
                  aria-hidden
                  initial={{ scale: 0 }}
                  animate={{ scale: 1 }}
                  transition={{ type: "spring", stiffness: 500, damping: 22 }}
                  className="absolute -right-1.5 -bottom-1.5 flex h-5 w-5 items-center justify-center rounded-full bg-success text-ink-900"
                >
                  <Check size={12} strokeWidth={2.6} />
                </motion.span>
              ) : null}
            </span>
            <span className="mt-2 text-[13px] text-text">{label(node.clientId)}</span>
            <span className="text-[11.5px] leading-snug text-text-muted">{nodeText(node)}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
