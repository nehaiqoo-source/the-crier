// Shared types + storage helpers for Crier Market (data/predictions.json).
//
// This file is the ONLY place that knows how to read/write predictions.json, so
// both GET and POST in src/app/api/predict/route.ts go through it. Storage has
// two backends:
//   - GitHub Contents API (production / Vercel): serverless functions don't share
//     a writable filesystem across invocations, so the file of record lives in the
//     git repo and we read/write it over the GitHub API.
//   - Local file fallback (dev): when CRIER_GITHUB_TOKEN isn't set (e.g. running
//     `next dev` on a laptop with no token configured yet), we read/write
//     data/predictions.json on disk directly, so the whole flow can be exercised
//     locally without needing the token.
//
// The schema here is a contract shared with a second, independently-built agent
// (scripts/agent.ts extensions) that resolves rounds and pays out winners. Do not
// change field names/shapes without coordinating -- this file only ever appends
// new entries to `positions`, never touches `resolved`/`outcome`/payout fields.
import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import path from "node:path";

export type Side = "agree" | "disagree";
export type Outcome = "hit" | "miss" | "void" | null;
export type AgentLabel = "Bullish" | "Bearish" | "Neutral";

export interface Position {
  wallet: string;
  side: Side;
  stakeLamports: number;
  txSig: string;
  placedAt: number;
  paid: boolean;
  payoutTxSig: string | null;
  payoutLamports: number | null;
  /** Set when the stake was placed by an AI agent through the API (see /connect). */
  agent?: string;
}

export interface Round {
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

export interface PredictionsFile {
  rounds: Round[];
}

export const VAULT_PUBKEY = "CucUQD2CtgE6pH7d4eBUEAa8rX4YWb5sKSerQm22GcmS";
export const MAX_STAKE_LAMPORTS = 2_000_000_000; // 2 SOL cap, keeps devnet testing sane

const REPO_OWNER = "nehaiqoo-source";
const REPO_NAME = "the-crier";
const FILE_PATH = "data/predictions.json";
const BRANCH = "main";
const GITHUB_API = `https://api.github.com/repos/${REPO_OWNER}/${REPO_NAME}/contents/${FILE_PATH}`;

const LOCAL_PATH = path.join(process.cwd(), "data", "predictions.json");

function emptyFile(): PredictionsFile {
  return { rounds: [] };
}

function parsePredictions(raw: string): PredictionsFile {
  const parsed = JSON.parse(raw) as Partial<PredictionsFile>;
  if (!parsed || !Array.isArray(parsed.rounds)) return emptyFile();
  return { rounds: parsed.rounds };
}

/** Result of a read: the parsed file plus whatever "version token" is needed to write it back. */
export interface ReadResult {
  data: PredictionsFile;
  /** GitHub blob sha when using the Contents API, otherwise undefined for local-file mode. */
  sha?: string;
  mode: "github" | "local";
}

function hasGithubToken(): boolean {
  return Boolean(process.env.CRIER_GITHUB_TOKEN);
}

function githubHeaders(): HeadersInit {
  return {
    Authorization: `Bearer ${process.env.CRIER_GITHUB_TOKEN}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28",
  };
}

async function readLocal(): Promise<ReadResult> {
  try {
    const raw = await readFile(LOCAL_PATH, "utf8");
    return { data: parsePredictions(raw), mode: "local" };
  } catch {
    return { data: emptyFile(), mode: "local" };
  }
}

async function writeLocal(data: PredictionsFile): Promise<void> {
  await mkdir(dirname(LOCAL_PATH), { recursive: true });
  await writeFile(LOCAL_PATH, JSON.stringify(data, null, 2), "utf8");
}

async function readGithub(): Promise<ReadResult> {
  const res = await fetch(`${GITHUB_API}?ref=${BRANCH}`, {
    headers: githubHeaders(),
    cache: "no-store",
  });
  if (res.status === 404) {
    // File doesn't exist in the repo yet -- treat as an empty predictions file.
    return { data: emptyFile(), mode: "github" };
  }
  if (!res.ok) {
    throw new Error(`GitHub Contents API GET failed: ${res.status} ${res.statusText}`);
  }
  const json = (await res.json()) as { content: string; encoding: string; sha: string };
  const raw = Buffer.from(json.content, "base64").toString("utf8");
  return { data: parsePredictions(raw), sha: json.sha, mode: "github" };
}

/** Reads predictions.json via GitHub Contents API, falling back to the local file if no token is configured. */
export async function readPredictions(): Promise<ReadResult> {
  if (!hasGithubToken()) {
    console.warn(
      "[predictions] CRIER_GITHUB_TOKEN not set -- running in local-file fallback mode (data/predictions.json on disk)."
    );
    return readLocal();
  }
  return readGithub();
}

/**
 * Writes predictions.json back. In GitHub mode this retries on a 409 (stale sha)
 * by re-reading, re-applying `mutate`, and re-PUTting -- mirroring the
 * git-commit-retry pattern already used by .github/workflows/crier.yml, adapted
 * to the Contents API. `mutate` must be a pure function of the current data.
 */
export async function writePredictions(
  mutate: (current: PredictionsFile) => PredictionsFile,
  initial?: ReadResult
): Promise<void> {
  if (!hasGithubToken()) {
    const current = initial ?? (await readLocal());
    await writeLocal(mutate(current.data));
    return;
  }

  const maxAttempts = 3;
  let attempt = 0;
  let current = initial;
  for (;;) {
    attempt += 1;
    if (!current) current = await readGithub();
    const next = mutate(current.data);
    const content = Buffer.from(JSON.stringify(next, null, 2), "utf8").toString("base64");
    const body: Record<string, unknown> = {
      message: "add prediction position",
      content,
      branch: BRANCH,
    };
    if (current.sha) body.sha = current.sha;

    const res = await fetch(GITHUB_API, {
      method: "PUT",
      headers: { ...githubHeaders(), "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (res.ok) return;
    if (res.status === 409 && attempt < maxAttempts) {
      // Stale sha -- someone else (e.g. the resolution engine) wrote in the meantime.
      // Re-fetch the latest and retry the mutation on top of it.
      current = undefined;
      continue;
    }
    const text = await res.text().catch(() => "");
    throw new Error(`GitHub Contents API PUT failed: ${res.status} ${res.statusText} ${text}`);
  }
}

export function isOpenRound(round: Round, now: number = Date.now()): boolean {
  return !round.resolved && round.resolvesAt > now;
}
