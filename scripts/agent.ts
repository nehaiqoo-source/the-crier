// The Crier agent: watches CoinGecko category market data and makes its own
// deterministic, rule-based bullish/bearish/neutral call on each tracked crypto
// narrative, with a plain-English reasoning sentence grounded in the real numbers.
// No LLM call — every call is a pure function of the fetched data, so it's free,
// fast, and auditable (see README.md "How the reasoning works").
//
// Run once:   node --env-file-if-exists=.env.local scripts/agent.ts
// Run on a loop for local testing: scripts/loop.sh (see that file / README).
// In production it runs twice an hour on GitHub Actions: crier.yml cron at :17, plus
// crier-keeper.yml dispatching it at :47 (GitHub cron alone is unreliable).
// Every run settles any round whose 24h window has closed and pays the winners;
// a fresh batch of calls + rounds is opened at most once every OPEN_EVERY_MS.
// Each run appends a record to data/runs.json, which the /agent console shows.
//
// Needs: COINGECKO_API_KEY (CoinGecko Pro API key).

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey, SystemProgram, Transaction, sendAndConfirmTransaction } from "@solana/web3.js";
import markets from "../src/markets.json" with { type: "json" };

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOG_PATH = `${__dirname}/../data/log.json`;
const PREDICTIONS_PATH = `${__dirname}/../data/predictions.json`;
const KEYPAIR_PATH = `${__dirname}/../data/devnet-keypair.json`;
const RUNS_PATH = `${__dirname}/../data/runs.json`;
const OPEN_EVERY_MS = 3 * 3600 * 1000 - 10 * 60 * 1000; // new calls every ~3h (10 min slack for cron drift)
const KEEP_RUNS = 400;
const DEVNET_RPC = "https://api.devnet.solana.com";
const ROUND_DURATION_MS = 24 * 3600 * 1000;
const KEEP_MS = 30 * 24 * 3600 * 1000; // keep a 30-day rolling window

// --- Thresholds for the rule-based call. Kept simple and auditable on purpose. ---
const BULL = 5; // 24h market cap change % at/above this -> Bullish
const BEAR = -5; // 24h market cap change % at/below this -> Bearish
const STRONG_BULL = 15;
const STRONG_BEAR = -15;
const HIGH_TURNOVER = 0.25; // volume24h / marketCap ratio considered "heavy" trading
const LOW_TURNOVER = 0.05; // ... considered "quiet" trading

export type Label = "Bullish" | "Bearish" | "Neutral";

export interface LogEntry {
  ts: number; // unix ms
  category: string; // CoinGecko category slug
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
  // Filled in on a later run once ~24h has passed (Tier 2 "track record"): did the
  // market actually move the direction this call predicted?
  outcome?: { checkedAt: number; priorTs: number; priorLabel: Label; actualChange24hSincePriorPct: number; hit: boolean | null };
}

interface Log {
  entries: LogEntry[];
}

interface CategoryRow {
  id: string;
  name: string;
  market_cap: number | null;
  market_cap_change_24h: number | null;
  volume_24h: number | null;
  top_3_coins_id?: string[];
  updated_at: string | null;
}

function fmtUsd(n: number | null): string {
  if (n == null || !Number.isFinite(n)) return "an unknown";
  if (n >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (n >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  return `$${n.toFixed(0)}`;
}

function prettyCoinName(id: string | undefined): string | null {
  if (!id) return null;
  return id
    .split("-")
    .map((w) => (w.length ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

function labelFor(change24h: number | null): Label {
  if (change24h == null) return "Neutral";
  if (change24h >= BULL) return "Bullish";
  if (change24h <= BEAR) return "Bearish";
  return "Neutral";
}

/** Build the one-sentence, plain-English call. Pure function of the input numbers. */
export function buildReasoning(name: string, row: CategoryRow): { label: Label; reasoning: string; turnover: number | null; topCoin: string | null } {
  const change = row.market_cap_change_24h ?? null;
  const mcap = row.market_cap ?? null;
  const vol = row.volume_24h ?? null;
  const turnover = mcap && vol != null ? vol / mcap : null;
  const topCoin = prettyCoinName(row.top_3_coins_id?.[0]);
  const label = labelFor(change);

  const mcapStr = fmtUsd(mcap);
  const changeAbs = change == null ? "an unknown amount" : `${Math.abs(change).toFixed(1)}%`;
  const leader = topCoin ? `, led by ${topCoin}` : "";

  let reasoning: string;
  if (label === "Bullish") {
    const strength = change != null && change >= STRONG_BULL ? "surging" : "climbing";
    const volNote = turnover != null && turnover >= HIGH_TURNOVER ? " on heavy trading volume" : "";
    reasoning = `${name} are up ${changeAbs} in 24h to ${mcapStr}${leader}: ${strength}${volNote}, momentum building.`;
  } else if (label === "Bearish") {
    const strength = change != null && change <= STRONG_BEAR ? "sharp sell-off" : "pullback";
    const volNote = turnover != null && turnover >= HIGH_TURNOVER ? ", with heavy volume confirming the move" : "";
    reasoning = `${name} are down ${changeAbs} in 24h to ${mcapStr}${leader}: a ${strength}${volNote}.`;
  } else {
    const turnoverNote =
      turnover != null && turnover <= LOW_TURNOVER
        ? " on thin trading volume"
        : turnover != null && turnover >= HIGH_TURNOVER
          ? " despite active trading volume"
          : "";
    reasoning = `${name} are roughly flat over 24h (${change == null ? "n/a" : (change >= 0 ? "+" : "") + change.toFixed(1) + "%"}) at ${mcapStr}${leader}${turnoverNote}. The narrative is treading water.`;
  }
  return { label, reasoning, turnover, topCoin };
}

// --- Crier Market: prediction rounds + pari-mutuel resolution/payout engine ---

export type PredictionSide = "agree" | "disagree";
export type Outcome = "hit" | "miss" | "void";

export interface Position {
  wallet: string;
  side: PredictionSide;
  stakeLamports: number;
  txSig: string;
  placedAt: number;
  paid: boolean;
  payoutTxSig: string | null;
  payoutLamports: number | null;
}

export interface Round {
  id: string;
  category: string;
  symbol: string;
  name: string;
  agentLabel: Label;
  agentReasoning: string;
  opensAt: number;
  resolvesAt: number;
  resolved: boolean;
  outcome: Outcome | null;
  actualChange24hPct: number | null;
  vaultPubkey: string;
  positions: Position[];
}

interface Predictions {
  rounds: Round[];
}

async function loadPredictions(): Promise<Predictions> {
  try {
    const raw = await readFile(PREDICTIONS_PATH, "utf8");
    const parsed = JSON.parse(raw) as Predictions;
    if (!Array.isArray(parsed.rounds)) return { rounds: [] };
    return parsed;
  } catch {
    return { rounds: [] };
  }
}

async function savePredictions(predictions: Predictions): Promise<void> {
  await mkdir(dirname(PREDICTIONS_PATH), { recursive: true });
  await writeFile(PREDICTIONS_PATH, JSON.stringify(predictions, null, 2) + "\n", "utf8");
}

async function loadVaultKeypair(): Promise<Keypair> {
  const raw = await readFile(KEYPAIR_PATH, "utf8");
  const secret = Uint8Array.from(JSON.parse(raw) as number[]);
  return Keypair.fromSecretKey(secret);
}

/** Same hit/miss rule as scorePriorCall, applied to a round's agentLabel. */
function isHit(agentLabel: Label, currentChange24h: number): boolean {
  if (agentLabel === "Bullish") return currentChange24h > 0;
  if (agentLabel === "Bearish") return currentChange24h < 0;
  return Math.abs(currentChange24h) < BULL;
}

/**
 * Decide outcome for a due-but-unresolved round and fill in pari-mutuel payout amounts
 * (lamports) on each position. Does NOT send any transactions -- that happens in a
 * separate pass so we can dry-run the total against the vault's on-chain balance first.
 */
function resolveRound(round: Round, byId: Map<string, CategoryRow>): void {
  const row = byId.get(round.category);
  const currentChange24h = row?.market_cap_change_24h ?? null;

  let outcome: Outcome;
  if (!row || currentChange24h == null) {
    outcome = "void";
  } else {
    outcome = isHit(round.agentLabel, currentChange24h) ? "hit" : "miss";
  }

  round.outcome = outcome;
  round.actualChange24hPct = currentChange24h;
  round.resolved = true;

  const totalPoolLamports = round.positions.reduce((sum, p) => sum + p.stakeLamports, 0);

  const refundEveryone = () => {
    for (const p of round.positions) {
      p.payoutLamports = p.stakeLamports;
      p.paid = false; // real refund transfer still needs to be sent
      p.payoutTxSig = null;
    }
  };

  if (outcome === "void") {
    refundEveryone();
    return;
  }

  const winningSide: PredictionSide = outcome === "hit" ? "agree" : "disagree";
  const winners = round.positions.filter((p) => p.side === winningSide);
  const sumWinningStake = winners.reduce((sum, p) => sum + p.stakeLamports, 0);

  if (winners.length === 0 || sumWinningStake === 0) {
    // Nobody backed the winning side -- avoid stranding the pool, refund everyone instead.
    refundEveryone();
    return;
  }

  for (const p of round.positions) {
    if (p.side === winningSide) {
      p.payoutLamports = Math.floor((totalPoolLamports * p.stakeLamports) / sumWinningStake);
      p.paid = false; // pending real transfer
      p.payoutTxSig = null;
    } else {
      p.payoutLamports = 0;
      p.paid = true; // zero payout, nothing to send
      p.payoutTxSig = null;
    }
  }
}

/**
 * Send pending (paid === false, payoutLamports > 0) payouts across all rounds, in order,
 * dry-running the total against the vault's current devnet balance first so we never
 * attempt a transfer we know will fail from insufficient funds. Any individual transfer
 * failure is caught and logged; that position is simply left paid:false for a future run.
 */
export interface PayoutRecord {
  roundId: string;
  symbol: string;
  wallet: string;
  lamports: number;
  sig: string;
  kind: "win" | "refund";
}

async function sendPendingPayouts(predictions: Predictions, vault: Keypair, paidOut: PayoutRecord[]): Promise<number> {
  const pending: { round: Round; position: Position }[] = [];
  for (const round of predictions.rounds) {
    if (!round.resolved) continue;
    for (const position of round.positions) {
      if (!position.paid && position.payoutLamports != null && position.payoutLamports > 0) {
        pending.push({ round, position });
      }
    }
  }
  if (pending.length === 0) return 0;
  let failures = 0;

  const connection = new Connection(DEVNET_RPC, "confirmed");
  let vaultBalance: number;
  try {
    vaultBalance = await connection.getBalance(vault.publicKey);
  } catch (err) {
    console.error(`Could not fetch vault balance, skipping all payouts this run: ${(err as Error).message}`);
    return pending.length;
  }

  const totalPending = pending.reduce((sum, { position }) => sum + (position.payoutLamports ?? 0), 0);
  if (totalPending > vaultBalance) {
    console.warn(
      `Vault balance (${vaultBalance} lamports) is insufficient to cover all pending payouts ` +
        `(${totalPending} lamports). Processing as many as the balance allows, in round order; ` +
        `the rest stay paid:false for a future run.`,
    );
  }

  let remaining = vaultBalance;
  for (const { round, position } of pending) {
    const amount = position.payoutLamports ?? 0;
    if (amount > remaining) {
      console.warn(`Skipping payout for round ${round.id} wallet ${position.wallet} (${amount} lamports) -- insufficient vault funds this run.`);
      failures++;
      continue;
    }
    let destination: PublicKey;
    try {
      destination = new PublicKey(position.wallet);
    } catch (err) {
      console.error(`Round ${round.id}: invalid wallet "${position.wallet}", leaving paid:false. Error: ${(err as Error).message}`);
      failures++;
      continue;
    }
    try {
      const tx = new Transaction().add(
        SystemProgram.transfer({ fromPubkey: vault.publicKey, toPubkey: destination, lamports: amount }),
      );
      const sig = await sendAndConfirmTransaction(connection, tx, [vault]);
      position.paid = true;
      position.payoutTxSig = sig;
      remaining -= amount;
      paidOut.push({
        roundId: round.id,
        symbol: round.symbol,
        wallet: position.wallet,
        lamports: amount,
        sig,
        kind: round.outcome === "void" || round.positions.every((p) => p.payoutLamports === p.stakeLamports) ? "refund" : "win",
      });
      console.log(`Round ${round.id}: paid ${amount} lamports to ${position.wallet} -- https://explorer.solana.com/tx/${sig}?cluster=devnet`);
    } catch (err) {
      console.error(`Round ${round.id}: payout transfer to ${position.wallet} failed, leaving paid:false for retry. Error: ${(err as Error).message}`);
      failures++;
    }
  }
  return failures;
}

// --- Run records (data/runs.json): what the agent did on each run, for the /agent console ---

export interface RunRecord {
  ts: number;
  finishedAt: number;
  trigger: string; // "schedule" | "workflow_dispatch" | "local"
  runUrl: string | null; // GitHub Actions log for this run
  categoriesScanned: number;
  calls: { symbol: string; name: string; label: Label; change24h: number | null }[];
  opened: number;
  openSkippedReason: string | null;
  settled: {
    roundId: string;
    symbol: string;
    name: string;
    agentLabel: Label;
    actualChange24hPct: number | null;
    outcome: Outcome | null;
    poolLamports: number;
    stakes: number;
  }[];
  payouts: PayoutRecord[];
  payoutFailures: number;
  vaultLamports: number | null;
}

async function appendRun(run: RunRecord): Promise<void> {
  let runs: RunRecord[] = [];
  try {
    const parsed = JSON.parse(await readFile(RUNS_PATH, "utf8")) as { runs?: RunRecord[] };
    if (Array.isArray(parsed.runs)) runs = parsed.runs;
  } catch {
    // first run
  }
  runs.push(run);
  runs = runs.slice(-KEEP_RUNS);
  await writeFile(RUNS_PATH, JSON.stringify({ runs }, null, 2) + "\n", "utf8");
}

async function loadLog(): Promise<Log> {
  try {
    const raw = await readFile(LOG_PATH, "utf8");
    return JSON.parse(raw) as Log;
  } catch {
    return { entries: [] };
  }
}

async function saveLog(log: Log): Promise<void> {
  await mkdir(dirname(LOG_PATH), { recursive: true });
  await writeFile(LOG_PATH, JSON.stringify(log, null, 2) + "\n", "utf8");
}

/** Tier 2: for a category, find the most recent prior entry from ~24h ago and score it. */
function scorePriorCall(entries: LogEntry[], category: string, now: number, currentChange24h: number | null): LogEntry["outcome"] | undefined {
  const dayAgo = now - 24 * 3600 * 1000;
  const windowMs = 3 * 3600 * 1000; // allow +/-3h slack since the agent doesn't always run exactly on schedule
  const candidates = entries.filter((e) => e.category === category && Math.abs(e.ts - dayAgo) <= windowMs);
  if (candidates.length === 0 || currentChange24h == null) return undefined;
  // Closest to exactly 24h ago.
  const prior = candidates.reduce((a, b) => (Math.abs(a.ts - dayAgo) < Math.abs(b.ts - dayAgo) ? a : b));
  // currentChange24h is the category's 24h change as of now; we approximate "did it move the
  // predicted direction since the prior call" using the sign of the prior call's label vs the
  // market cap change observed in this run (both are 24h-window changes from CoinGecko).
  let hit: boolean | null = null;
  if (prior.label === "Bullish") hit = currentChange24h > 0;
  else if (prior.label === "Bearish") hit = currentChange24h < 0;
  else hit = Math.abs(currentChange24h) < BULL;
  return { checkedAt: now, priorTs: prior.ts, priorLabel: prior.label, actualChange24hSincePriorPct: currentChange24h, hit };
}

async function main() {
  const key = process.env.COINGECKO_API_KEY;
  if (!key) {
    console.error("Missing COINGECKO_API_KEY (set it in .env.local)");
    process.exitCode = 1;
    return;
  }

  const res = await fetch("https://pro-api.coingecko.com/api/v3/coins/categories", {
    headers: { "x-cg-pro-api-key": key, accept: "application/json" },
  });
  if (!res.ok) {
    console.error(`CoinGecko /coins/categories failed: HTTP ${res.status} ${await res.text()}`);
    process.exitCode = 1;
    return;
  }
  const rows = (await res.json()) as CategoryRow[];
  const byId = new Map(rows.map((r) => [r.id, r]));

  const log = await loadLog();
  const predictions = await loadPredictions();
  const now = Date.now();
  let added = 0;

  let vault: Keypair | undefined;
  try {
    vault = await loadVaultKeypair();
  } catch (err) {
    console.warn(`Could not load devnet vault keypair (predictions market disabled this run): ${(err as Error).message}`);
  }
  const vaultPubkey = vault?.publicKey.toBase58() ?? "UNKNOWN";

  const lastOpenedAt = predictions.rounds.reduce((max, r) => Math.max(max, r.opensAt), 0);
  const forceOpen = process.env.CRIER_FORCE_OPEN === "1";
  const shouldOpen = forceOpen || now - lastOpenedAt >= OPEN_EVERY_MS;
  const openSkippedReason = shouldOpen
    ? null
    : `last batch opened ${Math.round((now - lastOpenedAt) / 60000)} min ago; next batch after ${Math.round(OPEN_EVERY_MS / 60000)} min`;
  const calls: RunRecord["calls"] = [];

  for (const m of shouldOpen ? markets : []) {
    const row = byId.get(m.category);
    if (!row) {
      console.warn(`No CoinGecko category data for "${m.category}" (${m.symbol}), skipping.`);
      continue;
    }
    const { label, reasoning, turnover, topCoin } = buildReasoning(m.name, row);
    const entry: LogEntry = {
      ts: now,
      category: m.category,
      symbol: m.symbol,
      name: m.name,
      label,
      reasoning,
      metrics: {
        marketCap: row.market_cap ?? null,
        change24h: row.market_cap_change_24h ?? null,
        volume24h: row.volume_24h ?? null,
        turnover,
        topCoin,
      },
      outcome: scorePriorCall(log.entries, m.category, now, row.market_cap_change_24h ?? null),
    };
    log.entries.push(entry);
    added++;
    calls.push({ symbol: m.symbol, name: m.name, label, change24h: row.market_cap_change_24h ?? null });
    console.log(`[${m.symbol}] ${label} — ${reasoning}`);

    predictions.rounds.push({
      id: `${m.category}-${now}`,
      category: m.category,
      symbol: m.symbol,
      name: m.name,
      agentLabel: label,
      agentReasoning: reasoning,
      opensAt: now,
      resolvesAt: now + ROUND_DURATION_MS,
      resolved: false,
      outcome: null,
      actualChange24hPct: null,
      vaultPubkey,
      positions: [],
    });
  }

  log.entries = log.entries.filter((e) => now - e.ts <= KEEP_MS);
  await saveLog(log);
  console.log(`Appended ${added} call(s). Log now has ${log.entries.length} entries (kept ${KEEP_MS / 86400000} days).`);

  if (!shouldOpen) console.log(`Not opening new rounds: ${openSkippedReason}.`);

  let resolvedCount = 0;
  const settled: RunRecord["settled"] = [];
  for (const round of predictions.rounds) {
    if (!round.resolved && round.resolvesAt <= now) {
      resolveRound(round, byId);
      resolvedCount++;
      settled.push({
        roundId: round.id,
        symbol: round.symbol,
        name: round.name,
        agentLabel: round.agentLabel,
        actualChange24hPct: round.actualChange24hPct,
        outcome: round.outcome,
        poolLamports: round.positions.reduce((sum, p) => sum + p.stakeLamports, 0),
        stakes: round.positions.length,
      });
      console.log(`Resolved round ${round.id}: outcome=${round.outcome} actualChange24h=${round.actualChange24hPct ?? "n/a"} positions=${round.positions.length}`);
    }
  }

  const payouts: PayoutRecord[] = [];
  let payoutFailures = 0;
  if (vault) {
    payoutFailures = await sendPendingPayouts(predictions, vault, payouts);
  } else if (resolvedCount > 0) {
    console.warn("No vault keypair loaded -- skipping payout sends this run; positions left paid:false for a future run.");
  }

  await savePredictions(predictions);

  let vaultLamports: number | null = null;
  if (vaultPubkey !== "UNKNOWN") {
    try {
      vaultLamports = await new Connection(DEVNET_RPC, "confirmed").getBalance(new PublicKey(vaultPubkey));
    } catch {
      // balance is informational only
    }
  }
  const { GITHUB_SERVER_URL, GITHUB_REPOSITORY, GITHUB_RUN_ID, GITHUB_EVENT_NAME } = process.env;
  await appendRun({
    ts: now,
    finishedAt: Date.now(),
    trigger: process.env.CRIER_TRIGGER ?? GITHUB_EVENT_NAME ?? "local",
    runUrl: GITHUB_RUN_ID ? `${GITHUB_SERVER_URL ?? "https://github.com"}/${GITHUB_REPOSITORY}/actions/runs/${GITHUB_RUN_ID}` : null,
    categoriesScanned: rows.length,
    calls,
    opened: calls.length,
    openSkippedReason,
    settled,
    payouts,
    payoutFailures,
    vaultLamports,
  });
  console.log(`Predictions market: ${added} new round(s) opened, ${resolvedCount} round(s) resolved this run. Total rounds: ${predictions.rounds.length}.`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
