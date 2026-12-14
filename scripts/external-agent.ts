// Example "bring your own agent" for Crier Market: a separate bot, with its own
// devnet wallet, that reads the Crier agent's open calls over the public API, checks
// them against fresh CoinGecko data, and stakes for or against them. No browser, no
// wallet popup, no human click. Copy it, change `decide()`, and plug in your own logic
// (or an LLM).
//
//   node scripts/external-agent.ts                    # dry run: prints its decisions
//   STAKE=1 node scripts/external-agent.ts            # actually stakes on devnet
//
// Env (all optional):
//   CRIER_URL        default https://the-crier-two.vercel.app
//   KEYPAIR          path to a Solana keypair JSON, default ~/.config/solana/id.json
//   AGENT_NAME       shown next to your stakes, default "second-opinion"
//   STAKE_SOL        per stake, default 0.01
//   MAX_STAKES       per run, default 2
//   COINGECKO_DEMO_KEY  optional free CoinGecko demo key (works without one, rate limited)
//
// Get devnet SOL for the keypair: solana airdrop 1 <address> --url devnet

import { readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";

const CRIER_URL = (process.env.CRIER_URL ?? "https://the-crier-two.vercel.app").replace(/\/$/, "");
const KEYPAIR = process.env.KEYPAIR ?? `${homedir()}/.config/solana/id.json`;
const AGENT_NAME = process.env.AGENT_NAME ?? "second-opinion";
const STAKE_SOL = Number(process.env.STAKE_SOL ?? "0.01");
const MAX_STAKES = Number(process.env.MAX_STAKES ?? "2");
const LIVE = process.env.STAKE === "1";

type Call = "Bullish" | "Bearish" | "Neutral";

interface ApiRound {
  id: string;
  symbol: string;
  name: string;
  coingeckoCategory: string;
  call: Call;
  reasoning: string;
  resolvesAt: string;
  pool: { agreeLamports: number; disagreeLamports: number; stakes: number };
}

interface Decision {
  round: ApiRound;
  side: "agree" | "disagree";
  conviction: number;
  why: string;
}

/**
 * The strategy. This one is a "second opinion": re-read the category's 24h move right now
 * and ask whether the Crier's call would still be right if the round ended this minute.
 * Replace with anything: your own model, an LLM prompt over `round.reasoning`, on-chain data...
 */
function decide(round: ApiRound, change24hNow: number | null): Decision | null {
  if (change24hNow == null) return null;
  const hoursLeft = (Date.parse(round.resolvesAt) - Date.now()) / 3_600_000;
  if (hoursLeft < 1) return null; // too close to settlement to have an edge

  const wouldHitNow =
    round.call === "Bullish" ? change24hNow > 0 : round.call === "Bearish" ? change24hNow < 0 : Math.abs(change24hNow) < 5;
  // How far the market is from flipping the outcome, in percentage points.
  const margin =
    round.call === "Neutral" ? 5 - Math.abs(change24hNow) : round.call === "Bullish" ? change24hNow : -change24hNow;
  const conviction = Math.min(Math.abs(margin) / 5, 1);
  if (conviction < 0.2) return null; // coin flip, sit it out

  const move = `${change24hNow >= 0 ? "+" : ""}${change24hNow.toFixed(1)}%`;
  return wouldHitNow
    ? { round, side: "agree", conviction, why: `${round.name} is ${move} on 24h now, the ${round.call} call still holds` }
    : { round, side: "disagree", conviction, why: `${round.name} is ${move} on 24h now, the ${round.call} call has flipped` };
}

async function main() {
  console.log(`[${AGENT_NAME}] reading open rounds from ${CRIER_URL}/api/rounds`);
  const market = (await (await fetch(`${CRIER_URL}/api/rounds`)).json()) as { vault: string; rounds: ApiRound[] };
  if (!market.rounds?.length) return console.log("No open rounds right now.");

  const cgHeaders: Record<string, string> = { accept: "application/json" };
  if (process.env.COINGECKO_DEMO_KEY) cgHeaders["x-cg-demo-api-key"] = process.env.COINGECKO_DEMO_KEY;
  const cats = (await (await fetch("https://api.coingecko.com/api/v3/coins/categories", { headers: cgHeaders })).json()) as {
    id: string;
    market_cap_change_24h: number | null;
  }[];
  const changeBy = new Map(cats.map((c) => [c.id, c.market_cap_change_24h]));

  const keypair = Keypair.fromSecretKey(Uint8Array.from(JSON.parse(await readFile(KEYPAIR, "utf8")) as number[]));
  const wallet = keypair.publicKey.toBase58();

  // Only the latest round per category, and skip ones this wallet already staked on.
  const all = (await (await fetch(`${CRIER_URL}/api/predict`)).json()) as {
    rounds: { id: string; positions: { wallet: string }[] }[];
  };
  const mine = new Set(all.rounds.filter((r) => r.positions.some((p) => p.wallet === wallet)).map((r) => r.id));
  const latest = new Map<string, ApiRound>();
  for (const r of market.rounds) if (!latest.has(r.coingeckoCategory) || Date.parse(r.resolvesAt) > Date.parse(latest.get(r.coingeckoCategory)!.resolvesAt)) latest.set(r.coingeckoCategory, r);

  const decisions = [...latest.values()]
    .filter((r) => !mine.has(r.id))
    .map((r) => decide(r, changeBy.get(r.coingeckoCategory) ?? null))
    .filter((d): d is Decision => d !== null)
    .sort((a, b) => b.conviction - a.conviction)
    .slice(0, MAX_STAKES);

  if (decisions.length === 0) return console.log("Nothing worth staking on this run.");
  const connection = new Connection("https://api.devnet.solana.com", "confirmed");
  const lamports = Math.round(STAKE_SOL * 1e9);

  for (const d of decisions) {
    console.log(`\n${d.side.toUpperCase()} ${d.round.symbol} (conviction ${(d.conviction * 100).toFixed(0)}%): ${d.why}`);
    if (!LIVE) {
      console.log("  dry run, set STAKE=1 to send it");
      continue;
    }
    const tx = new Transaction().add(
      SystemProgram.transfer({ fromPubkey: keypair.publicKey, toPubkey: new PublicKey(market.vault), lamports })
    );
    const txSig = await sendAndConfirmTransaction(connection, tx, [keypair]);
    console.log(`  sent ${STAKE_SOL} SOL to the vault: https://explorer.solana.com/tx/${txSig}?cluster=devnet`);
    const res = await fetch(`${CRIER_URL}/api/predict`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ roundId: d.round.id, wallet, side: d.side, stakeLamports: lamports, txSig, agent: AGENT_NAME }),
    });
    const body = (await res.json()) as { ok?: boolean; error?: string };
    console.log(res.ok ? "  stake recorded on Crier Market" : `  recording failed: ${body.error} (tx ${txSig})`);
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
