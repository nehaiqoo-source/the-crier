// Serves data/log.json (the agent's append-only local log) to the frontend feed.
// Read-only: this route never writes to the log, the agent script (scripts/agent.ts)
// does that on its own schedule.
import { NextResponse } from "next/server";
import { readFile } from "node:fs/promises";
import path from "node:path";

export const dynamic = "force-dynamic";

const LOG_PATH = path.join(process.cwd(), "data", "log.json");

export async function GET() {
  try {
    const raw = await readFile(LOG_PATH, "utf8");
    const log = JSON.parse(raw) as { entries: unknown[] };
    // Most recent first, capped so the feed stays snappy.
    const entries = [...log.entries].reverse().slice(0, 300);
    return NextResponse.json({ entries });
  } catch {
    return NextResponse.json({ entries: [] });
  }
}
