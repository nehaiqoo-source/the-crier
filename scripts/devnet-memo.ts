// Tier 2 (design only, not live): a tamper-evident public record of The Crier's calls
// on Solana devnet, via the cheap SPL Memo program. This writes a short digest of the
// most recent log entries into a devnet transaction's memo field, using the agent's own
// freshly-generated keypair.
//
// Status: NOT funded, NOT sent. This script generates/loads a local devnet keypair and
// builds the transaction, but refuses to broadcast it unless you explicitly opt in (see
// CRIER_DEVNET_SEND below) and the keypair already holds devnet SOL. That funding step
// and the explicit opt-in both need the user's separate approval before this goes live —
// see README.md "Publishing (not done yet)".
//
// Usage (safe, local-only by default):
//   node --env-file-if-exists=.env.local scripts/devnet-memo.ts
//     -> generates/loads data/devnet-keypair.json (gitignored), builds the memo
//        transaction from data/log.json, prints the would-be memo + the keypair's
//        public key, and exits without sending anything.
//
// To actually broadcast (only after funding the printed public key with devnet SOL,
// and only with explicit user approval):
//   CRIER_DEVNET_SEND=1 node --env-file-if-exists=.env.local scripts/devnet-memo.ts

import { readFile, writeFile, mkdir } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, Keypair, PublicKey, Transaction, TransactionInstruction, sendAndConfirmTransaction } from "@solana/web3.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const LOG_PATH = `${__dirname}/../data/log.json`;
const KEYPAIR_PATH = `${__dirname}/../data/devnet-keypair.json`;
const MEMO_PROGRAM_ID = new PublicKey("MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr");
const DEVNET_RPC = "https://api.devnet.solana.com";

interface LogEntry {
  ts: number;
  category: string;
  label: string;
  reasoning: string;
}

async function loadOrCreateKeypair(): Promise<Keypair> {
  try {
    const raw = await readFile(KEYPAIR_PATH, "utf8");
    const secret = Uint8Array.from(JSON.parse(raw) as number[]);
    return Keypair.fromSecretKey(secret);
  } catch {
    const kp = Keypair.generate();
    await mkdir(dirname(KEYPAIR_PATH), { recursive: true });
    await writeFile(KEYPAIR_PATH, JSON.stringify(Array.from(kp.secretKey)), "utf8");
    console.log(`Generated a new devnet keypair, saved to ${KEYPAIR_PATH} (gitignored).`);
    return kp;
  }
}

/** A short, deterministic digest of the latest calls -- small enough for one memo. */
function buildMemo(entries: LogEntry[]): string {
  const latest = entries.slice(-13); // one run's worth of categories
  const lines = latest.map((e) => `${e.category}:${e.label}`);
  const asOf = latest.at(-1)?.ts ?? Date.now();
  return `the-crier calls@${asOf} ${lines.join(",")}`.slice(0, 500); // memo program has no hard limit, keep it sane
}

async function main() {
  const kp = await loadOrCreateKeypair();
  console.log(`Devnet public key: ${kp.publicKey.toBase58()}`);

  let log: { entries: LogEntry[] };
  try {
    log = JSON.parse(await readFile(LOG_PATH, "utf8"));
  } catch {
    console.log("No data/log.json yet -- run `npm run agent` first.");
    return;
  }
  if (log.entries.length === 0) {
    console.log("Log is empty -- nothing to memo yet.");
    return;
  }

  const memo = buildMemo(log.entries);
  console.log(`Memo (${memo.length} bytes): ${memo}`);

  const connection = new Connection(DEVNET_RPC, "confirmed");
  const ix = new TransactionInstruction({
    keys: [],
    programId: MEMO_PROGRAM_ID,
    data: Buffer.from(memo, "utf8"),
  });
  const tx = new Transaction().add(ix);

  if (process.env.CRIER_DEVNET_SEND !== "1") {
    console.log(
      "\nDry run only -- not sent. This keypair is not funded with devnet SOL, and " +
        "broadcasting needs explicit approval. Set CRIER_DEVNET_SEND=1 to attempt a real " +
        "send once the address above holds devnet SOL (e.g. from a devnet faucet).",
    );
    return;
  }

  const balance = await connection.getBalance(kp.publicKey);
  if (balance === 0) {
    console.error(`Keypair ${kp.publicKey.toBase58()} has 0 devnet SOL. Fund it before sending.`);
    process.exitCode = 1;
    return;
  }

  const sig = await sendAndConfirmTransaction(connection, tx, [kp]);
  console.log(`Sent: https://explorer.solana.com/tx/${sig}?cluster=devnet`);
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
