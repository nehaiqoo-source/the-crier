"use client";

// One-line "the agent is working" strip for the home page: what its last run did
// and when the next one is, linking to the full agent log.
import Link from "next/link";
import { useEffect, useState } from "react";
import type { RunRecord } from "@/lib/runs";

interface Summary {
  now: number;
  nextScheduledRunAt: number;
  runs: RunRecord[];
}

function mins(ms: number) {
  const m = Math.max(0, Math.round(ms / 60000));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)}h ${m % 60}m`;
}

export function AgentStrip() {
  const [data, setData] = useState<Summary | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const load = () =>
      fetch("/api/agent?limit=12", { cache: "no-store" })
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => d && setData(d as Summary))
        .catch(() => {});
    load();
    const a = setInterval(load, 60_000);
    const b = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, []);

  if (!data || data.runs.length === 0) return null;
  const last = data.runs[0];
  const lastBatch = data.runs.find((r) => r.calls.length > 0);
  const settled = data.runs.reduce((s, r) => s + r.settled.length, 0);
  const paid = data.runs.reduce((s, r) => s + r.payouts.reduce((x, p) => x + p.lamports, 0), 0);

  const parts: string[] = [];
  if (last.calls.length > 0) parts.push(`made ${last.calls.length} calls and opened ${last.opened} rounds`);
  if (last.settled.length > 0) parts.push(`settled ${last.settled.length} rounds`);
  if (last.payouts.length > 0) parts.push(`sent ${last.payouts.length} payouts`);
  if (parts.length === 0) parts.push("checked the market, nothing due");

  return (
    <Link
      href="/agent"
      className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border px-4 py-3 text-sm transition-colors hover:opacity-90"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <span className="flex items-center gap-2 font-semibold">
        <span className="crier-pulse" aria-hidden />
        Agent ran {mins(now - last.finishedAt)} ago
      </span>
      <span className="text-muted">
        {parts.join(", ")}.
        {lastBatch && lastBatch !== last && ` Last calls ${mins(now - lastBatch.ts)} ago.`}
        {settled > 0 && ` ${settled} rounds settled, ${(paid / 1e9).toFixed(2)} SOL paid out recently.`} Next run in{" "}
        {mins(data.nextScheduledRunAt - now)}.
      </span>
      <span className="ml-auto font-medium" style={{ color: "var(--accent)" }}>
        Open the agent log
      </span>
    </Link>
  );
}
