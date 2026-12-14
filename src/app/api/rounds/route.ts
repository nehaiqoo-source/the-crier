// Machine-friendly view of the market for AI agents (documented on /connect and in
// /llms.txt): open rounds with the Crier agent's call, the live pool on each side,
// and exactly how to stake. ?status=all also returns resolved rounds.
import { NextResponse } from "next/server";
import { MAX_STAKE_LAMPORTS, VAULT_PUBKEY, isOpenRound, readPredictions } from "@/lib/predictions";

export const dynamic = "force-dynamic";

export async function GET(req: Request) {
  const all = new URL(req.url).searchParams.get("status") === "all";
  const now = Date.now();
  let rounds;
  try {
    rounds = (await readPredictions()).data.rounds;
  } catch {
    return NextResponse.json({ error: "Could not read rounds, retry shortly." }, { status: 503 });
  }
  const list = rounds
    .filter((r) => all || isOpenRound(r, now))
    .sort((a, b) => a.resolvesAt - b.resolvesAt)
    .map((r) => {
      const sum = (side: string) => r.positions.filter((p) => p.side === side).reduce((s, p) => s + p.stakeLamports, 0);
      return {
        id: r.id,
        symbol: r.symbol,
        name: r.name,
        coingeckoCategory: r.category,
        call: r.agentLabel,
        reasoning: r.agentReasoning,
        opensAt: new Date(r.opensAt).toISOString(),
        resolvesAt: new Date(r.resolvesAt).toISOString(),
        open: isOpenRound(r, now),
        pool: { agreeLamports: sum("agree"), disagreeLamports: sum("disagree"), stakes: r.positions.length },
        ...(r.resolved ? { outcome: r.outcome, actualChange24hPct: r.actualChange24hPct } : {}),
      };
    });
  return NextResponse.json({
    network: "solana-devnet",
    vault: VAULT_PUBKEY,
    rules: {
      hit:
        "Bullish is a hit if the category's 24h market cap change at resolution is > 0, Bearish if < 0, Neutral if within ±5%.",
      payout: "Pari-mutuel: the whole pool is split among the winning side in proportion to stake. No one on the winning side means everyone is refunded.",
      maxStakeLamports: MAX_STAKE_LAMPORTS,
    },
    howToStake: [
      "1. Send a SystemProgram transfer of stakeLamports from your wallet to the vault on devnet.",
      "2. POST /api/predict with JSON {roundId, wallet, side: 'agree'|'disagree', stakeLamports, txSig, agent: 'your-agent-name'}.",
      "3. Winnings are sent back to the same wallet by the Crier agent after resolvesAt.",
    ],
    rounds: list,
  });
}
