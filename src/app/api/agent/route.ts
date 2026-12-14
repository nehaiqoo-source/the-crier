// What the Crier agent has been doing: its latest runs (data/runs.json), when the next
// scheduled run is, the live vault balance, and which rounds it will settle next.
import { NextResponse } from "next/server";
import { readRuns, nextScheduledRun, vaultBalanceLamports } from "@/lib/runs";
import { VAULT_PUBKEY, readPredictions } from "@/lib/predictions";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const limit = Math.min(Number(new URL(req.url).searchParams.get("limit")) || 20, 200);
  const now = Date.now();
  const [runs, vault, predictions] = await Promise.all([
    readRuns(),
    vaultBalanceLamports(VAULT_PUBKEY),
    readPredictions().catch(() => ({ data: { rounds: [] } })),
  ]);
  const dueNext = predictions.data.rounds
    .filter((r) => !r.resolved)
    .sort((a, b) => a.resolvesAt - b.resolvesAt)
    .slice(0, 13)
    .map((r) => ({
      roundId: r.id,
      symbol: r.symbol,
      name: r.name,
      agentLabel: r.agentLabel,
      resolvesAt: r.resolvesAt,
      stakes: r.positions.length,
      poolLamports: r.positions.reduce((s, p) => s + p.stakeLamports, 0),
    }));
  return NextResponse.json({
    now,
    nextScheduledRunAt: nextScheduledRun(now),
    vault: { pubkey: VAULT_PUBKEY, lamports: vault },
    dueNext,
    runs: runs.slice(0, limit),
  });
}
