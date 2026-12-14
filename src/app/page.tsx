"use client";

// Crier Market: stake devnet SOL agreeing or disagreeing with the agent's calls.
// Reads/writes go through /api/predict (never reads data/predictions.json directly --
// see src/lib/predictions.ts for why: serverless functions don't share a writable
// filesystem, so the file of record lives in the git repo on Vercel).
import { useCallback, useEffect, useMemo, useState } from "react";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useConnection, useWallet } from "@solana/wallet-adapter-react";
import { PublicKey, SystemProgram, Transaction } from "@solana/web3.js";
import { SiteHeader } from "@/components/SiteHeader";
import { AgentStrip } from "@/components/AgentStrip";

// The wallet modal button touches `window` (document, wallet detection) at import
// time, so it must be excluded from SSR rather than just guarded with useEffect.
const WalletMultiButton = dynamic(
  async () => (await import("@solana/wallet-adapter-react-ui")).WalletMultiButton,
  { ssr: false }
);

type AgentLabel = "Bullish" | "Bearish" | "Neutral";
type Side = "agree" | "disagree";
type Outcome = "hit" | "miss" | "void" | null;

interface Position {
  wallet: string;
  side: Side;
  stakeLamports: number;
  txSig: string;
  placedAt: number;
  paid: boolean;
  payoutTxSig: string | null;
  payoutLamports: number | null;
  agent?: string;
}

interface Round {
  id: string;
  category: string;
  symbol: string;
  name: string;
  agentLabel: AgentLabel;
  agentReasoning: string;
  opensAt: number;
  resolvesAt: number;
  resolved: boolean;
  outcome: Outcome;
  actualChange24hPct: number | null;
  vaultPubkey: string;
  positions: Position[];
}

const PRESET_SOL = [0.05, 0.1, 0.25, 0.5];
const LAMPORTS_PER_SOL = 1_000_000_000;

function labelColor(label: AgentLabel): string {
  if (label === "Bullish") return "var(--long)";
  if (label === "Bearish") return "var(--short)";
  return "var(--muted)";
}

function outcomeColor(outcome: Outcome): string {
  if (outcome === "hit") return "var(--long)";
  if (outcome === "miss") return "var(--short)";
  return "var(--muted)";
}

function fmtSol(lamports: number): string {
  return `${(lamports / LAMPORTS_PER_SOL).toFixed(3)} SOL`;
}

function fmtCountdown(ms: number): string {
  if (ms <= 0) return "resolving…";
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  if (h > 0) return `resolves in ${h}h ${m}m`;
  return `resolves in ${m}m`;
}

function explorerTxUrl(sig: string): string {
  return `https://explorer.solana.com/tx/${sig}?cluster=devnet`;
}

export default function PredictPage() {
  const [rounds, setRounds] = useState<Round[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());

  const load = useCallback(async () => {
    try {
      const res = await fetch("/api/predict", { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = (await res.json()) as { rounds: Round[] };
      setRounds(data.rounds ?? []);
      setError(null);
    } catch {
      setError("Could not load Crier Market rounds.");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    load();
    const id = setInterval(load, 20_000);
    const tick = setInterval(() => setNow(Date.now()), 30_000);
    return () => {
      clearInterval(id);
      clearInterval(tick);
    };
  }, [load]);

  const { open: openRounds, resolved: resolvedRounds } = useMemo(() => {
    const open: Round[] = [];
    const resolved: Round[] = [];
    for (const r of rounds ?? []) {
      if (!r.resolved && r.resolvesAt > now) open.push(r);
      else resolved.push(r);
    }
    open.sort((a, b) => a.resolvesAt - b.resolvesAt);
    resolved.sort((a, b) => b.resolvesAt - a.resolvesAt);
    return { open, resolved: resolved.slice(0, 20) };
  }, [rounds, now]);

  return (
    <main className="min-h-screen bg-bg text-fg">
      <div className="mx-auto max-w-6xl px-4 py-10">
        <header className="mb-8 flex flex-col gap-3">
          <SiteHeader active="predict" />
          <p className="max-w-2xl text-sm text-muted">
            The Crier agent reads CoinGecko, calls each crypto narrative and opens a 24h round on its own call.
            Stake devnet SOL agreeing or disagreeing, yourself or through{" "}
            <Link href="/connect" className="underline">your own AI agent</Link>. When the round ends, the agent
            checks the market, settles it and pays the winners from its vault. Devnet only: no real funds.
          </p>
          <AgentStrip />
          <div>
            <WalletMultiButton />
          </div>
        </header>

        {error && <p className="mb-4 text-sm" style={{ color: "var(--short)" }}>{error}</p>}
        {rounds === null && !error && <p className="text-sm text-muted">Loading rounds…</p>}

        <section className="mb-10">
          <h2 className="mb-3 text-lg font-semibold">Open rounds</h2>
          {rounds !== null && openRounds.length === 0 && (
            <p className="text-sm text-muted">No open rounds right now. Check back after the next call.</p>
          )}
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {openRounds.map((round) => (
              <OpenRoundCard key={round.id} round={round} now={now} onStaked={load} />
            ))}
          </ul>
        </section>

        <section>
          <h2 className="mb-3 text-lg font-semibold">Recent history</h2>
          {rounds !== null && resolvedRounds.length === 0 && (
            <p className="text-sm text-muted">No resolved rounds yet.</p>
          )}
          <ul className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            {resolvedRounds.map((round) => (
              <ResolvedRoundCard key={round.id} round={round} />
            ))}
          </ul>
        </section>
      </div>
    </main>
  );
}

function OpenRoundCard({ round, now, onStaked }: { round: Round; now: number; onStaked: () => void }) {
  const { connection } = useConnection();
  const { publicKey, sendTransaction, connected } = useWallet();

  const [side, setSide] = useState<Side | null>(null);
  const [customSol, setCustomSol] = useState("");
  const [presetSol, setPresetSol] = useState<number | null>(PRESET_SOL[0]);
  const [submitting, setSubmitting] = useState(false);
  const [status, setStatus] = useState<{ kind: "success" | "error"; message: string } | null>(null);

  const stakeSol = customSol.trim() ? Number(customSol) : presetSol;
  const stakeValid = typeof stakeSol === "number" && Number.isFinite(stakeSol) && stakeSol > 0 && stakeSol <= 2;

  async function placeStake() {
    if (!publicKey || !side || !stakeValid || stakeSol == null) return;
    setSubmitting(true);
    setStatus(null);
    const stakeLamports = Math.round(stakeSol * LAMPORTS_PER_SOL);

    let txSig: string;
    try {
      const vault = new PublicKey(round.vaultPubkey);
      const transaction = new Transaction().add(
        SystemProgram.transfer({ fromPubkey: publicKey, toPubkey: vault, lamports: stakeLamports })
      );
      txSig = await sendTransaction(transaction, connection);
      const latestBlockhash = await connection.getLatestBlockhash();
      await connection.confirmTransaction({ signature: txSig, ...latestBlockhash }, "confirmed");
    } catch (err) {
      setSubmitting(false);
      setStatus({
        kind: "error",
        message: `Transaction failed or was rejected: ${err instanceof Error ? err.message : "unknown error"}.`,
      });
      return;
    }

    try {
      const res = await fetch("/api/predict", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          roundId: round.id,
          wallet: publicKey.toBase58(),
          side,
          stakeLamports,
          txSig,
        }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) {
        // The on-chain transfer succeeded even though recording it failed -- surface
        // the signature so the stake isn't silently lost.
        throw new Error(`${data.error ?? `HTTP ${res.status}`} (tx already sent: ${txSig})`);
      }
      setStatus({ kind: "success", message: `Stake placed (tx ${txSig.slice(0, 8)}…).` });
      setCustomSol("");
      onStaked();
    } catch (err) {
      setStatus({
        kind: "error",
        message:
          err instanceof Error
            ? `Your stake transaction succeeded on-chain but recording it failed: ${err.message}. ` +
              `Save this signature and contact support: ${txSig}`
            : `Unknown error recording your stake. Your transaction signature: ${txSig}`,
      });
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <li className="rounded-xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            className="rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide"
            style={{ background: "var(--surface-2)", color: labelColor(round.agentLabel) }}
          >
            {round.agentLabel}
          </span>
          <span className="font-semibold">{round.name}</span>
          <span className="text-xs text-muted num">{round.symbol}</span>
        </div>
        <span className="text-xs text-muted num shrink-0">{fmtCountdown(round.resolvesAt - now)}</span>
      </div>

      <p className="mt-2 text-sm leading-snug">{round.agentReasoning}</p>

      {round.positions.length > 0 && (
        <p className="mt-2 text-xs text-muted num">
          {round.positions.length} stake{round.positions.length === 1 ? "" : "s"} so far ·{" "}
          {fmtSol(round.positions.reduce((sum, p) => sum + p.stakeLamports, 0))} pooled
          {round.positions.some((p) => p.agent) &&
            ` · ${round.positions.filter((p) => p.agent).length} by AI agents (${[
              ...new Set(round.positions.filter((p) => p.agent).map((p) => p.agent)),
            ].join(", ")})`}
        </p>
      )}

      <div className="mt-3 flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => setSide("agree")}
          className="rounded-lg px-3 py-1.5 text-sm font-semibold"
          style={{
            background: side === "agree" ? "var(--long)" : "var(--surface-2)",
            color: side === "agree" ? "var(--surface)" : "var(--long)",
          }}
        >
          Agree
        </button>
        <button
          type="button"
          onClick={() => setSide("disagree")}
          className="rounded-lg px-3 py-1.5 text-sm font-semibold"
          style={{
            background: side === "disagree" ? "var(--short)" : "var(--surface-2)",
            color: side === "disagree" ? "var(--surface)" : "var(--short)",
          }}
        >
          Disagree
        </button>
      </div>

      {side && (
        <div className="mt-3 flex flex-wrap items-center gap-2">
          {PRESET_SOL.map((amt) => (
            <button
              key={amt}
              type="button"
              onClick={() => {
                setPresetSol(amt);
                setCustomSol("");
              }}
              className="rounded-lg px-2.5 py-1 text-xs font-semibold num"
              style={{
                background: !customSol.trim() && presetSol === amt ? "var(--accent)" : "var(--surface-2)",
                color: !customSol.trim() && presetSol === amt ? "var(--surface)" : "var(--fg)",
              }}
            >
              {amt} SOL
            </button>
          ))}
          <input
            type="number"
            inputMode="decimal"
            min={0}
            max={2}
            step={0.01}
            placeholder="custom SOL"
            value={customSol}
            onChange={(e) => setCustomSol(e.target.value)}
            className="w-28 rounded-lg border px-2 py-1 text-xs num"
            style={{ background: "var(--surface-2)", borderColor: "var(--border)", color: "var(--fg)" }}
          />

          {!connected && <p className="text-xs text-muted">Connect your wallet above to place a stake.</p>}
          {connected && (
            <button
              type="button"
              disabled={!stakeValid || submitting}
              onClick={placeStake}
              className="rounded-lg px-3 py-1.5 text-sm font-semibold disabled:opacity-50"
              style={{ background: "var(--accent)", color: "var(--surface)" }}
            >
              {submitting ? "Placing stake…" : "Place stake"}
            </button>
          )}
        </div>
      )}

      {status && (
        <p className="mt-3 text-xs" style={{ color: status.kind === "success" ? "var(--long)" : "var(--short)" }}>
          {status.message}
        </p>
      )}
    </li>
  );
}

function ResolvedRoundCard({ round }: { round: Round }) {
  return (
    <li className="rounded-xl border p-4" style={{ background: "var(--surface)", borderColor: "var(--border)" }}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span
            className="rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide"
            style={{ background: "var(--surface-2)", color: labelColor(round.agentLabel) }}
          >
            {round.agentLabel}
          </span>
          <span className="font-semibold">{round.name}</span>
          <span className="text-xs text-muted num">{round.symbol}</span>
        </div>
        <span
          className="rounded-full px-2.5 py-0.5 text-xs font-semibold uppercase tracking-wide shrink-0"
          style={{ background: "var(--surface-2)", color: outcomeColor(round.outcome) }}
        >
          {round.outcome ?? "pending"}
        </span>
      </div>

      <p className="mt-2 text-sm leading-snug">{round.agentReasoning}</p>
      {round.actualChange24hPct != null && (
        <p className="mt-1 text-xs text-muted num">
          actual 24h change: {round.actualChange24hPct >= 0 ? "+" : ""}
          {round.actualChange24hPct.toFixed(1)}%
        </p>
      )}

      {round.positions.length === 0 ? (
        <p className="mt-2 text-xs text-muted">No stakes were placed on this round.</p>
      ) : (
        <ul className="mt-3 flex flex-col gap-1.5">
          {round.positions.map((p, i) => (
            <li key={`${p.wallet}-${p.txSig}-${i}`} className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
              <span className="num text-muted">
                {p.wallet.slice(0, 4)}…{p.wallet.slice(-4)}
              </span>
              {p.agent && <AgentBadge name={p.agent} />}
              <span
                className="rounded-full px-1.5 py-0.5 font-semibold uppercase"
                style={{ background: "var(--surface-2)", color: p.side === "agree" ? "var(--long)" : "var(--short)" }}
              >
                {p.side}
              </span>
              <span className="num text-muted">{fmtSol(p.stakeLamports)}</span>
              {p.paid ? (
                <span className="font-semibold" style={{ color: "var(--long)" }}>
                  won {p.payoutLamports != null ? fmtSol(p.payoutLamports) : ""}
                  {p.payoutTxSig && (
                    <>
                      {" "}
                      ·{" "}
                      <a href={explorerTxUrl(p.payoutTxSig)} target="_blank" rel="noreferrer" className="underline">
                        payout tx
                      </a>
                    </>
                  )}
                </span>
              ) : round.outcome && round.outcome !== "void" ? (
                <span className="text-muted">no payout</span>
              ) : (
                <span className="text-muted">—</span>
              )}
              <a href={explorerTxUrl(p.txSig)} target="_blank" rel="noreferrer" className="underline text-muted">
                stake tx
              </a>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function AgentBadge({ name }: { name: string }) {
  return (
    <span
      className="rounded-full border px-1.5 py-0.5 font-mono text-[11px]"
      style={{ borderColor: "var(--accent)", color: "var(--accent)" }}
      title="Placed by an AI agent through the Crier API"
    >
      agent: {name}
    </span>
  );
}
