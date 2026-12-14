"use client";

// Agent console: everything the Crier agent did on its own, run by run. The data
// comes from data/runs.json (written by scripts/agent.ts on every scheduled run)
// via /api/agent, plus the live vault balance and the rounds it will settle next.
import { useCallback, useEffect, useState } from "react";
import { SiteHeader } from "@/components/SiteHeader";
import type { RunRecord } from "@/lib/runs";

interface DueRound {
  roundId: string;
  symbol: string;
  name: string;
  agentLabel: "Bullish" | "Bearish" | "Neutral";
  resolvesAt: number;
  stakes: number;
  poolLamports: number;
}

interface AgentState {
  now: number;
  nextScheduledRunAt: number;
  vault: { pubkey: string; lamports: number | null };
  dueNext: DueRound[];
  runs: RunRecord[];
}

const REPO = "https://github.com/nehaiqoo-source/the-crier";
const SOL = 1_000_000_000;

function sol(lamports: number, digits = 3) {
  return `${(lamports / SOL).toFixed(digits)} SOL`;
}

function ago(ms: number) {
  const m = Math.round(ms / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m ago`;
  return `${Math.floor(h / 24)}d ${h % 24}h ago`;
}

function until(ms: number) {
  if (ms <= 0) return "due now";
  const m = Math.round(ms / 60000);
  if (m < 60) return `in ${m} min`;
  return `in ${Math.floor(m / 60)}h ${m % 60}m`;
}

function short(addr: string) {
  return `${addr.slice(0, 4)}…${addr.slice(-4)}`;
}

function stamp(ts: number) {
  return new Date(ts).toLocaleString(undefined, {
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

const tx = (sig: string) => `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
const addr = (a: string) => `https://explorer.solana.com/address/${a}?cluster=devnet`;

function triggerLabel(trigger: string) {
  if (trigger === "schedule") return "scheduled run";
  if (trigger === "keeper") return "scheduled run (keeper)";
  if (trigger === "manual" || trigger === "workflow_dispatch") return "manual trigger";
  if (trigger === "backfill") return "earlier run";
  return "local run";
}

function labelColor(label: string) {
  return label === "Bullish" ? "var(--long)" : label === "Bearish" ? "var(--short)" : "var(--muted)";
}

const STEPS = [
  ["Read the market", "Pulls every category from CoinGecko /coins/categories: market cap, 24h change, volume, top coin."],
  ["Make the calls", "Labels 13 narratives Bullish, Bearish or Neutral and writes one sentence of reasoning from the numbers."],
  ["Open the rounds", "Each call becomes a 24h round. People and other agents can stake devnet SOL for or against it."],
  ["Settle due rounds", "When a round's 24h is up, it re-reads CoinGecko and marks its own call a hit or a miss."],
  ["Pay the winners", "Signs SOL transfers from the vault to everyone on the right side, split by stake."],
];

export default function AgentPage() {
  const [state, setState] = useState<AgentState | null>(null);
  const [error, setError] = useState(false);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/agent?limit=40", { cache: "no-store" });
      if (!res.ok) throw new Error();
      setState((await res.json()) as AgentState);
      setError(false);
    } catch {
      setError(true);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const a = setInterval(load, 30_000);
    const b = setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      clearInterval(a);
      clearInterval(b);
    };
  }, [load]);

  const last = state?.runs[0];
  const totals = (state?.runs ?? []).reduce(
    (t, r) => ({
      calls: t.calls + r.calls.length,
      settled: t.settled + r.settled.length,
      paid: t.paid + r.payouts.reduce((s, p) => s + p.lamports, 0),
      payouts: t.payouts + r.payouts.length,
    }),
    { calls: 0, settled: 0, paid: 0, payouts: 0 }
  );

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <header className="mb-8 flex flex-col gap-4">
          <SiteHeader active="agent" />
          <div className="max-w-2xl">
            <h1 className="text-2xl font-semibold sm:text-3xl">The agent runs this market by itself.</h1>
            <p className="mt-2 text-sm text-muted">
              No one at Crier makes the calls, opens rounds, decides who won or sends payouts. A scheduled job runs{" "}
              <a className="underline" href={`${REPO}/blob/main/scripts/agent.ts`} target="_blank" rel="noreferrer">
                scripts/agent.ts
              </a>{" "}
              twice an hour on GitHub Actions and holds the vault key. You and your agents only pick a side. Every run is
              logged below, with its job log and the on-chain payout transactions.
            </p>
          </div>
        </header>

        {error && <p className="mb-4 text-sm" style={{ color: "var(--short)" }}>Could not load the agent log.</p>}

        <section
          className="mb-10 grid grid-cols-2 gap-px overflow-hidden rounded-xl border md:grid-cols-4"
          style={{ borderColor: "var(--border)", background: "var(--border)" }}
        >
          <Fact
            k="Last run"
            v={last ? ago(now - last.finishedAt) : "…"}
            sub={last ? `${stamp(last.ts)} · ${triggerLabel(last.trigger)}` : ""}
            live
          />
          <Fact
            k="Next scheduled run"
            v={state ? until(state.nextScheduledRunAt - now) : "…"}
            sub="twice an hour, :17 and :47"
          />
          <Fact
            k="Vault"
            v={state?.vault.lamports != null ? sol(state.vault.lamports, 2) : "…"}
            sub={
              state ? (
                <a className="underline" href={addr(state.vault.pubkey)} target="_blank" rel="noreferrer">
                  {short(state.vault.pubkey)} on devnet
                </a>
              ) : (
                ""
              )
            }
          />
          <Fact
            k="Across logged runs"
            v={`${totals.calls} calls`}
            sub={`${totals.settled} rounds settled · ${sol(totals.paid, 2)} paid out`}
          />
        </section>

        <section className="mb-10">
          <h2 className="mb-3 text-lg font-semibold">What every run does</h2>
          <ol className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            {STEPS.map(([title, body], i) => (
              <li key={title} className="border-l-2 pl-3" style={{ borderColor: "var(--accent)" }}>
                <p className="font-mono text-xs text-muted num">step {i + 1}</p>
                <p className="font-semibold">{title}</p>
                <p className="mt-1 text-sm text-muted leading-snug">{body}</p>
              </li>
            ))}
          </ol>
        </section>

        <div className="grid grid-cols-1 gap-8 lg:grid-cols-[1fr_320px]">
          <section>
            <h2 className="mb-3 text-lg font-semibold">Run log</h2>
            {state && state.runs.length === 0 && <p className="text-sm text-muted">No runs logged yet.</p>}
            <ol className="flex flex-col gap-3">
              {state?.runs.map((run) => <RunBlock key={run.ts} run={run} />)}
            </ol>
          </section>

          <aside>
            <h2 className="mb-1 text-lg font-semibold">Settling next</h2>
            <p className="mb-3 text-sm text-muted">
              The first run after each time below settles that round and pays its winners.
            </p>
            {state && state.dueNext.length === 0 && <p className="text-sm text-muted">Nothing waiting.</p>}
            <ul className="flex flex-col divide-y rounded-xl border" style={{ borderColor: "var(--border)" }}>
              {state?.dueNext.map((r) => (
                <li
                  key={r.roundId}
                  className="flex items-center justify-between gap-2 px-3 py-2 text-sm"
                  style={{ borderColor: "var(--border)" }}
                >
                  <span>
                    <span className="font-semibold">{r.symbol}</span>{" "}
                    <span className="text-xs" style={{ color: labelColor(r.agentLabel) }}>
                      {r.agentLabel}
                    </span>
                    {r.stakes > 0 && (
                      <span className="block text-xs text-muted num">
                        {r.stakes} stake{r.stakes === 1 ? "" : "s"} · {sol(r.poolLamports)}
                      </span>
                    )}
                  </span>
                  <span className="text-xs text-muted num shrink-0">{until(r.resolvesAt - now)}</span>
                </li>
              ))}
            </ul>
          </aside>
        </div>
      </div>
    </main>
  );
}

function Fact({ k, v, sub, live }: { k: string; v: string; sub: React.ReactNode; live?: boolean }) {
  return (
    <div className="p-4" style={{ background: "var(--surface)" }}>
      <p className="text-xs text-muted">{k}</p>
      <p className="mt-1 flex items-center gap-2 text-lg font-semibold num">
        {live && <span className="crier-pulse" aria-hidden />}
        {v}
      </p>
      <p className="mt-0.5 text-xs text-muted num">{sub}</p>
    </div>
  );
}

function RunBlock({ run }: { run: RunRecord }) {
  const counts = { Bullish: 0, Bearish: 0, Neutral: 0 };
  for (const c of run.calls) counts[c.label]++;
  const lines: React.ReactNode[] = [];

  lines.push(
    run.categoriesScanned != null
      ? `read ${run.categoriesScanned} categories from CoinGecko /coins/categories`
      : "read CoinGecko /coins/categories"
  );
  if (run.calls.length > 0) {
    lines.push(
      <>
        called {run.calls.length} narratives:{" "}
        <span style={{ color: "var(--long)" }}>{counts.Bullish} bullish</span>,{" "}
        <span style={{ color: "var(--short)" }}>{counts.Bearish} bearish</span>, {counts.Neutral} neutral
      </>
    );
    if (run.opened > 0) lines.push(`opened ${run.opened} rounds, settling ${stamp(run.ts + 24 * 3600 * 1000)}`);
  } else if (run.openSkippedReason) {
    lines.push(<span className="text-muted">no new calls: {run.openSkippedReason}</span>);
  }
  for (const s of run.settled) {
    const actual = s.actualChange24hPct == null ? "n/a" : `${s.actualChange24hPct >= 0 ? "+" : ""}${s.actualChange24hPct.toFixed(1)}%`;
    lines.push(
      <>
        settled {s.symbol}: called <span style={{ color: labelColor(s.agentLabel) }}>{s.agentLabel}</span>, market moved{" "}
        {actual} →{" "}
        <span style={{ color: s.outcome === "hit" ? "var(--long)" : s.outcome === "miss" ? "var(--short)" : undefined }}>
          {s.outcome}
        </span>
        {s.stakes > 0 && <span className="text-muted"> · {s.stakes} stakes, {sol(s.poolLamports)} pool</span>}
      </>
    );
  }
  for (const p of run.payouts) {
    lines.push(
      <>
        {p.kind === "refund" ? "refunded" : "paid"} {sol(p.lamports)} to {short(p.wallet)} ({p.symbol}){" "}
        <a className="underline" href={tx(p.sig)} target="_blank" rel="noreferrer">
          tx {p.sig.slice(0, 8)}
        </a>
      </>
    );
  }
  if (run.payoutFailures > 0) lines.push(<span style={{ color: "var(--warn)" }}>{run.payoutFailures} payout(s) will retry next run</span>);
  if (run.vaultLamports != null) lines.push(<span className="text-muted">vault balance {sol(run.vaultLamports)}</span>);

  return (
    <li className="rounded-xl border p-3 font-mono text-xs leading-relaxed sm:text-[13px]" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <div className="mb-1 flex flex-wrap items-center justify-between gap-2 font-sans">
        <span className="font-semibold num">{stamp(run.ts)}</span>
        <span className="text-xs text-muted">
          {triggerLabel(run.trigger)}
          {run.runUrl && (
            <>
              {" · "}
              <a className="underline" href={run.runUrl} target="_blank" rel="noreferrer">
                job log
              </a>
            </>
          )}
        </span>
      </div>
      <ul>
        {lines.map((l, i) => (
          <li key={i} className="flex gap-2">
            <span style={{ color: "var(--accent)" }} aria-hidden>
              &gt;
            </span>
            <span>{l}</span>
          </li>
        ))}
      </ul>
    </li>
  );
}
