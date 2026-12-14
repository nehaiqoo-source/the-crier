// Read side of data/runs.json: one record per agent run (scripts/agent.ts writes it,
// the GitHub Actions workflow commits it, and every commit redeploys the site, so the
// file bundled with the deployment is always the latest the agent has published).
import { readFile } from "node:fs/promises";
import path from "node:path";
import type { AgentLabel, Outcome } from "@/lib/predictions";

export interface RunRecord {
  ts: number;
  finishedAt: number;
  trigger: string;
  runUrl: string | null;
  categoriesScanned: number | null;
  calls: { symbol: string; name: string; label: AgentLabel; change24h: number | null }[];
  opened: number;
  openSkippedReason: string | null;
  settled: {
    roundId: string;
    symbol: string;
    name: string;
    agentLabel: AgentLabel;
    actualChange24hPct: number | null;
    outcome: Outcome;
    poolLamports: number;
    stakes: number;
  }[];
  payouts: { roundId: string; symbol: string; wallet: string; lamports: number; sig: string; kind: "win" | "refund" }[];
  payoutFailures: number;
  vaultLamports: number | null;
}

const RUNS_PATH = path.join(process.cwd(), "data", "runs.json");

/** Newest first. */
export async function readRuns(): Promise<RunRecord[]> {
  try {
    const parsed = JSON.parse(await readFile(RUNS_PATH, "utf8")) as { runs?: RunRecord[] };
    return Array.isArray(parsed.runs) ? [...parsed.runs].reverse() : [];
  } catch {
    return [];
  }
}

/** Runs are scheduled at :17 (crier.yml cron) and :47 (crier-keeper.yml) every hour. */
export function nextScheduledRun(now: number = Date.now()): number {
  const d = new Date(now);
  const min = d.getUTCMinutes();
  if (min < 17) d.setUTCMinutes(17, 0, 0);
  else if (min < 47) d.setUTCMinutes(47, 0, 0);
  else {
    d.setUTCHours(d.getUTCHours() + 1);
    d.setUTCMinutes(17, 0, 0);
  }
  return d.getTime();
}

export const DEVNET_RPC = "https://api.devnet.solana.com";

export async function vaultBalanceLamports(pubkey: string): Promise<number | null> {
  try {
    const res = await fetch(DEVNET_RPC, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [pubkey] }),
      cache: "no-store",
      signal: AbortSignal.timeout(4000),
    });
    const json = (await res.json()) as { result?: { value?: number } };
    return typeof json.result?.value === "number" ? json.result.value : null;
  } catch {
    return null;
  }
}
