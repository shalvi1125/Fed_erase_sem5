"use client";

import { motion, useReducedMotion } from "framer-motion";
import type { ReactNode } from "react";

import { formatDate, shortHash } from "@/components/app/ui";
import { ChainLink, Cube, Database, FileMinus, Hospital, Lock, Mail, Network, Send, Shield, User } from "@/components/ui/icons";
import type { Schemas } from "@/lib/api/client";
import { roleLabel } from "@/lib/roles";

type Entry = Schemas["AuditEntryOut"];

const AREA_ICON: Record<string, (size: number) => ReactNode> = {
  auth: (s) => <Lock size={s} />,
  deletion: (s) => <FileMinus size={s} />,
  job: (s) => <Network size={s} />,
  model: (s) => <Cube size={s} />,
  invitation: (s) => <Mail size={s} />,
  user: (s) => <User size={s} />,
  hospital: (s) => <Hospital size={s} />,
  contributions: (s) => <Database size={s} />,
  access_request: (s) => <Send size={s} />,
};

/** Icon for an audit action by its area ("deletion.approved" -> deletion). */
export function actionIcon(action: string, size = 14): ReactNode {
  const area = action.split(".")[0] ?? "";
  return (AREA_ICON[area] ?? ((s: number) => <Shield size={s} />))(size);
}

/** "deletion.approved" -> "deletion approved". */
export const actionLabel = (action: string): string => action.replace(/[._]+/g, " ").trim();

const WHY = [
  { icon: <User size={18} />, title: "Who did what", body: "Every sign-in, approval, job and deletion." },
  { icon: <ChainLink size={18} />, title: "Each entry seals the last", body: "Its hash includes the previous entry's hash." },
  { icon: <Shield size={18} />, title: "Edits get caught", body: "Change one entry and every later hash stops matching." },
  { icon: <FileMinus size={18} />, title: "Proof for deletions", body: "Request, second-person approval, unlearning, erasure." },
];

/** Why the log exists, as four icon cards. */
export function AuditWhy() {
  return (
    <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
      {WHY.map((item, i) => (
        <motion.li
          key={item.title}
          initial={{ opacity: 0, y: 8 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ delay: i * 0.07 }}
          className="flex gap-3 rounded-2xl border border-line bg-ink-900/40 p-4"
        >
          <span aria-hidden className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-line-strong text-glow-300">
            {item.icon}
          </span>
          <span>
            <span className="block text-[13.5px] text-text">{item.title}</span>
            <span className="block text-[12px] leading-snug text-text-muted">{item.body}</span>
          </span>
        </motion.li>
      ))}
    </ul>
  );
}

/**
 * The newest entries as linked blocks, oldest on the left. A link is solid when the
 * right block's prev_hash equals the left block's hash (as stored); when entries you
 * cannot see sit in between (hospital view, filters), the link is dotted.
 */
export function ChainStrip({ entries, max = 5 }: { entries: Entry[]; max?: number }) {
  const still = useReducedMotion() ?? false;
  const shown = [...entries].sort((a, b) => a.id - b.id).slice(-max);
  if (shown.length === 0) return null;
  return (
    <ol className="flex items-stretch overflow-x-auto pb-2" aria-label="Newest audit entries as a hash chain">
      {shown.map((entry, i) => {
        const previous = shown[i - 1];
        const linked = previous !== undefined && entry.prev_hash === previous.hash;
        return (
          <li key={entry.id} className={`flex items-center ${previous ? "min-w-[11rem] flex-[1_1_0]" : "min-w-[8rem] flex-[0.8_1_0]"}`} data-linked={previous ? String(linked) : undefined}>
            {previous ? (
              <span className="relative mx-1 flex w-10 shrink-0 flex-col items-center sm:w-12" title={linked ? `prev_hash ${shortHash(entry.prev_hash, 12)} = hash of #${previous.id}` : "Entries you cannot see sit in between"}>
                <span className={`relative h-[2px] w-full ${linked ? "bg-success/50" : "border-t-2 border-dotted border-line-strong bg-transparent"}`}>
                  {linked && !still ? (
                    <motion.span
                      aria-hidden
                      data-loop="hash"
                      className="absolute top-1/2 h-2 w-2 -translate-y-1/2 rounded-full bg-success shadow-[0_0_10px_2px_rgb(92_242_181/0.6)]"
                      animate={{ left: ["0%", "100%"], opacity: [0, 1, 0] }}
                      transition={{ duration: 1.6, repeat: Infinity, delay: i * 0.3, ease: "easeInOut" }}
                    />
                  ) : null}
                </span>
                <span className={`mt-1.5 ${linked ? "text-success" : "text-text-dim"}`} aria-hidden>
                  <ChainLink size={14} />
                </span>
                <span className="text-[10px] text-text-dim">{linked ? "linked" : "…"}</span>
              </span>
            ) : null}
            <motion.div
              initial={{ opacity: 0, scale: 0.92 }}
              animate={{ opacity: 1, scale: 1 }}
              transition={{ delay: i * 0.08 }}
              className="min-w-0 flex-1 rounded-2xl border border-line bg-ink-900/50 p-3"
            >
              <p className="flex items-center justify-between text-[11px] text-text-dim">
                <span>#{entry.id}</span>
                <span title={formatDate(entry.ts)}>{new Date(entry.ts).toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" })}</span>
              </p>
              <p className="mt-1.5 flex items-center gap-1.5 text-[12.5px] text-text capitalize">
                <span aria-hidden className="text-glow-300">
                  {actionIcon(entry.action)}
                </span>
                <span className="truncate" title={entry.action}>
                  {actionLabel(entry.action)}
                </span>
              </p>
              <p className="text-[11px] text-text-muted">{entry.actor_role ? roleLabel(entry.actor_role) : "system"}</p>
              <p className="mt-2 rounded-lg bg-text/[0.05] px-2 py-1 font-mono text-[10.5px] text-text-dim" title={entry.hash}>
                hash {shortHash(entry.hash, 8)}
              </p>
            </motion.div>
          </li>
        );
      })}
    </ol>
  );
}
