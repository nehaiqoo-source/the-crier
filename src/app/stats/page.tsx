"use client";

import { useEffect, useState, useCallback } from "react";
import { SiteHeader } from "@/components/SiteHeader";

type Label = "Bullish" | "Bearish" | "Neutral";

interface LogEntry {
  ts: number;
  category: string;
  symbol: string;
  name: string;
  label: Label;
  reasoning: string;
  metrics: {
    marketCap: number | null;
    change24h: number | null;
    volume24h: number | null;
    turnover: number | null;
    topCoin: string | null;
  };
  outcome?: { hit: boolean | null; priorLabel: Label };
}

interface CategoryStats {
  category: string;
  calls: number;
  resolved: number;
  wins: number;
}

function pct(n: number, d: number): string {
  if (d === 0) return "—";
  return `${((n / d) * 100).toFixed(0)}%`;
}

export default function StatsPage() {
  const [entries, setEntries] = useState<LogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/log", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { entries: LogEntry[] };
      setEntries(data.entries);
      setError(null);
    } catch {
      setError("Could not load the log.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  const list = entries ?? [];
  const totalCalls = list.length;
  const resolved = list.filter((e) => e.outcome && e.outcome.hit != null);
  const wins = resolved.filter((e) => e.outcome?.hit === true);
  const winRate = pct(wins.length, resolved.length);

  // Streak: walk resolved entries from most recent (list is newest-first)
  // and count consecutive hits or consecutive misses.
  let streakLabel = "No resolved calls yet";
  if (resolved.length > 0) {
    const firstHit = resolved[0].outcome?.hit === true;
    let count = 0;
    for (const e of resolved) {
      const hit = e.outcome?.hit === true;
      if (hit === firstHit) {
        count++;
      } else {
        break;
      }
    }
    streakLabel = firstHit ? `${count}-call win streak` : `${count}-call miss streak`;
  }

  const byLabel: Record<Label, number> = { Bullish: 0, Bearish: 0, Neutral: 0 };
  for (const e of list) byLabel[e.label] = (byLabel[e.label] ?? 0) + 1;

  const catMap = new Map<string, CategoryStats>();
  for (const e of list) {
    const c = catMap.get(e.category) ?? { category: e.category, calls: 0, resolved: 0, wins: 0 };
    c.calls++;
    if (e.outcome && e.outcome.hit != null) {
      c.resolved++;
      if (e.outcome.hit === true) c.wins++;
    }
    catMap.set(e.category, c);
  }
  const categories = [...catMap.values()].sort((a, b) => b.calls - a.calls);

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <header className="mb-8 flex flex-col gap-3">
          <SiteHeader active="stats" />
          <p className="max-w-2xl text-sm text-muted">
            How Crier Market&apos;s agent calls have held up over time, computed from the same log the feed reads.
          </p>
        </header>

        {error && <p className="text-sm" style={{ color: "var(--short)" }}>{error}</p>}
        {entries === null && !error && <p className="text-sm text-muted">Loading stats…</p>}

        {entries !== null && (
          <div className="flex flex-col gap-6">
            <section className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label="Total calls" value={String(totalCalls)} />
              <Stat label="Resolved" value={String(resolved.length)} />
              <Stat label="Win rate" value={winRate} />
              <Stat label="Streak" value={streakLabel} small />
            </section>

            <div className="grid grid-cols-1 gap-6 lg:grid-cols-[1fr_2fr] lg:items-start">
            <section
              className="rounded-xl border p-4"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">
                Calls by label
              </h2>
              <div className="flex flex-wrap gap-4 text-sm num">
                <span style={{ color: "var(--long)" }}>Bullish {byLabel.Bullish}</span>
                <span style={{ color: "var(--short)" }}>Bearish {byLabel.Bearish}</span>
                <span style={{ color: "var(--muted)" }}>Neutral {byLabel.Neutral}</span>
              </div>
            </section>

            <section
              className="rounded-xl border p-4"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted">
                By category
              </h2>
              {categories.length === 0 ? (
                <p className="text-sm text-muted">No calls logged yet.</p>
              ) : (
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="text-xs text-muted">
                      <th className="pb-2 font-medium">Category</th>
                      <th className="pb-2 font-medium num">Calls</th>
                      <th className="pb-2 font-medium num">Win rate</th>
                    </tr>
                  </thead>
                  <tbody>
                    {categories.map((c) => (
                      <tr key={c.category} className="border-t" style={{ borderColor: "var(--border)" }}>
                        <td className="py-1.5 pr-2">{c.category}</td>
                        <td className="py-1.5 num">{c.calls}</td>
                        <td className="py-1.5 num">{pct(c.wins, c.resolved)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
            </div>
          </div>
        )}
      </div>
    </main>
  );
}

function Stat({ label, value, small }: { label: string; value: string; small?: boolean }) {
  return (
    <div
      className="rounded-xl border p-3"
      style={{ background: "var(--surface)", borderColor: "var(--border)" }}
    >
      <div className={`font-bold num ${small ? "text-base" : "text-2xl"}`}>{value}</div>
      <div className="text-xs text-muted">{label}</div>
    </div>
  );
}
