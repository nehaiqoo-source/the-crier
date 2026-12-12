// The Crier agent: watches CoinGecko category market data and makes its own
// deterministic, rule-based bullish/bearish/neutral call on each tracked crypto
// narrative, with a plain-English reasoning sentence grounded in the real numbers.
// No LLM call — every call is a pure function of the fetched data, so it's free,
// fast, and auditable (see README.md "How the reasoning works").
//
// Run once:   node --env-file-if-exists=.env.local scripts/agent.ts
// Run on a loop for local testing: scripts/loop.sh (see that file / README).
// In production this is intended to run on a schedule via GitHub Actions, every
// ~30 minutes, modeled on long-tail-perps/.github/workflows/keeper.yml's
// schedule + workflow_dispatch + concurrency pattern (not set up yet — see README).
//
// Needs: COINGECKO_API_KEY (CoinGecko Pro API key).

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import markets from "../src/markets.json" with { type: "json" };

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOG_PATH = `${__dirname}/../data/log.json`;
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
    reasoning = `${name} are up ${changeAbs} in 24h to ${mcapStr}${leader} — ${strength}${volNote}, momentum building.`;
  } else if (label === "Bearish") {
    const strength = change != null && change <= STRONG_BEAR ? "sharp sell-off" : "pullback";
    const volNote = turnover != null && turnover >= HIGH_TURNOVER ? ", with heavy volume confirming the move" : "";
    reasoning = `${name} are down ${changeAbs} in 24h to ${mcapStr}${leader} — a ${strength}${volNote}.`;
  } else {
    const turnoverNote =
      turnover != null && turnover <= LOW_TURNOVER
        ? "on thin trading volume"
        : turnover != null && turnover >= HIGH_TURNOVER
          ? "despite active trading volume"
          : "";
    reasoning = `${name} are roughly flat over 24h (${change == null ? "n/a" : (change >= 0 ? "+" : "") + change.toFixed(1) + "%"}) at ${mcapStr}${leader} ${turnoverNote} — the narrative is treading water.`.replace(/\s+—/, " —").replace(/\s+/g, " ").trim();
  }
  return { label, reasoning, turnover, topCoin };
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
  const now = Date.now();
  let added = 0;

  for (const m of markets) {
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
    console.log(`[${m.symbol}] ${label} — ${reasoning}`);
  }

  log.entries = log.entries.filter((e) => now - e.ts <= KEEP_MS);
  await saveLog(log);
  console.log(`Appended ${added} call(s). Log now has ${log.entries.length} entries (kept ${KEEP_MS / 86400000} days).`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
