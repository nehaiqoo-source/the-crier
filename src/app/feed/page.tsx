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

function relTime(ts: number): string {
  const diffMs = Date.now() - ts;
  const s = Math.round(diffMs / 1000);
  if (s < 60) return "just now";
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.round(h / 24);
  return `${d}d ago`;
}

function labelColor(label: Label): string {
  if (label === "Bullish") return "var(--long)";
  if (label === "Bearish") return "var(--short)";
  return "var(--muted)";
}

function fmtUsd(n: number | null): string {
  if (n == null) return "—";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  return `$${n.toFixed(0)}`;
}

export default function Home() {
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
    // load() is async; its setState calls happen after the fetch resolves, not
    // synchronously within this effect body.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const id = setInterval(load, 30_000);
    return () => clearInterval(id);
  }, [load]);

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <header className="mb-8 flex flex-col gap-3">
          <SiteHeader active="feed" />
          <p className="max-w-2xl text-sm text-muted">
            Crier Market&apos;s agent watches crypto narratives on CoinGecko and calls each one bullish, bearish, or
            neutral, on a schedule, with no human in the loop. Every call below is rule-based, not an LLM guess; see
            the README for the exact thresholds. Head to Predict to stake devnet SOL alongside the agent&apos;s calls.
          </p>
        </header>

        {error && <p className="text-sm" style={{ color: "var(--short)" }}>{error}</p>}
        {entries === null && !error && <p className="text-sm text-muted">Loading the feed…</p>}
        {entries !== null && entries.length === 0 && (
          <p className="text-sm text-muted">
            No calls logged yet. Run <code className="num">npm run agent</code> to make the first one.
          </p>
        )}

        <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {entries?.map((e, i) => (
            <li
              key={`${e.category}-${e.ts}-${i}`}
              className="rounded-xl border p-4"
              style={{ background: "var(--surface)", borderColor: "var(--border)" }}
            >
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <span
                    className="rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide"
                    style={{ background: "var(--surface-2)", color: labelColor(e.label) }}
                  >
                    {e.label}
                  </span>
                  <span className="font-semibold">{e.name}</span>
                  <span className="text-xs text-muted num">{e.symbol}</span>
                </div>
                <span className="text-xs text-muted shrink-0">{relTime(e.ts)}</span>
              </div>

              <p className="mt-2 text-sm leading-snug">{e.reasoning}</p>

              <div className="mt-3 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted num">
                <span>Market cap {fmtUsd(e.metrics.marketCap)}</span>
                <span>
                  24h {e.metrics.change24h == null ? "—" : `${e.metrics.change24h >= 0 ? "+" : ""}${e.metrics.change24h.toFixed(1)}%`}
                </span>
                <span>Volume {fmtUsd(e.metrics.volume24h)}</span>
                {e.outcome && e.outcome.hit != null && (
                  <span style={{ color: e.outcome.hit ? "var(--long)" : "var(--short)" }}>
                    prior {e.outcome.priorLabel} call {e.outcome.hit ? "confirmed ✓" : "missed ✗"}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
