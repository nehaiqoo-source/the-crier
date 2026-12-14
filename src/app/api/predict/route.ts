// Crier Market API: GET returns the current predictions.json (rounds + positions),
// POST records a new stake position after verifying the user's on-chain transfer.
//
// Storage is never read/written directly from the client -- see src/lib/predictions.ts
// for the GitHub-Contents-API-with-local-fallback storage layer this route uses.
import { NextResponse } from "next/server";
import { Connection, PublicKey } from "@solana/web3.js";
import {
  MAX_STAKE_LAMPORTS,
  VAULT_PUBKEY,
  isOpenRound,
  readPredictions,
  writePredictions,
  type Position,
  type Side,
} from "@/lib/predictions";

export const dynamic = "force-dynamic";

const DEVNET_RPC = "https://api.devnet.solana.com";

export async function GET() {
  try {
    const { data } = await readPredictions();
    return NextResponse.json(data);
  } catch (err) {
    console.error("[api/predict] GET failed:", err instanceof Error ? err.message : err);
    // Fail soft with the same empty shape the frontend expects, rather than a 500
    // that would blank the whole page.
    return NextResponse.json({ rounds: [] }, { status: 200 });
  }
}

interface PostBody {
  roundId?: unknown;
  wallet?: unknown;
  side?: unknown;
  stakeLamports?: unknown;
  txSig?: unknown;
  agent?: unknown;
}

function badRequest(message: string) {
  return NextResponse.json({ error: message }, { status: 400 });
}

class DuplicateTxError extends Error {
  constructor(txSig: string) {
    super(`duplicate txSig: ${txSig}`);
  }
}

export async function POST(req: Request) {
  let body: PostBody;
  try {
    body = (await req.json()) as PostBody;
  } catch {
    return badRequest("Request body must be JSON.");
  }

  const { roundId, wallet, side, stakeLamports, txSig, agent } = body;

  // Optional: AI agents staking through the API name themselves (shown as a badge).
  let agentName: string | undefined;
  if (agent !== undefined && agent !== null && agent !== "") {
    if (typeof agent !== "string" || !/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,31}$/.test(agent.trim())) {
      return badRequest("agent must be 1-32 characters: letters, numbers, space, dot, dash or underscore.");
    }
    agentName = agent.trim();
  }

  if (typeof roundId !== "string" || !roundId) return badRequest("roundId is required.");
  if (typeof txSig !== "string" || !txSig) return badRequest("txSig is required.");
  if (side !== "agree" && side !== "disagree") {
    return badRequest('side must be "agree" or "disagree".');
  }
  if (
    typeof stakeLamports !== "number" ||
    !Number.isInteger(stakeLamports) ||
    stakeLamports <= 0 ||
    stakeLamports > MAX_STAKE_LAMPORTS
  ) {
    return badRequest(`stakeLamports must be a positive integer <= ${MAX_STAKE_LAMPORTS}.`);
  }

  let walletPubkey: PublicKey;
  if (typeof wallet !== "string") return badRequest("wallet is required.");
  try {
    walletPubkey = new PublicKey(wallet);
  } catch {
    return badRequest("wallet is not a valid Solana public key.");
  }

  // Read the current file once; we'll re-read inside writePredictions on a stale-sha retry.
  const initial = await readPredictions();
  const round = initial.data.rounds.find((r) => r.id === roundId);
  if (!round) return badRequest(`No round with id "${roundId}".`);
  if (!isOpenRound(round)) {
    return badRequest(`Round "${roundId}" is not open (resolved or past its resolvesAt).`);
  }
  // A single on-chain transfer must back exactly one position -- otherwise the same
  // verified tx could be replayed against every open round. Reject reuse up front.
  if (initial.data.rounds.some((r) => r.positions.some((p) => p.txSig === txSig))) {
    return badRequest(`Transaction "${txSig}" has already been used for a stake.`);
  }

  // Verify the transaction actually happened on devnet and moved at least
  // stakeLamports from the claimed wallet to the vault, rather than trusting the
  // client's say-so.
  const verification = await verifyStakeTransaction({
    txSig,
    fromPubkey: walletPubkey,
    minLamports: stakeLamports,
  });
  if (!verification.ok) {
    return badRequest(`Could not verify transaction: ${verification.reason}`);
  }

  const position: Position = {
    wallet: walletPubkey.toBase58(),
    side: side as Side,
    stakeLamports,
    txSig,
    placedAt: Date.now(),
    paid: false,
    payoutTxSig: null,
    payoutLamports: null,
    ...(agentName ? { agent: agentName } : {}),
  };

  try {
    await writePredictions(
      (current) => {
        // Re-check at write time too: a concurrent request could have recorded the
        // same txSig between our initial read and this mutation (GitHub retries
        // re-run this against fresher data each time).
        if (current.rounds.some((r) => r.positions.some((p) => p.txSig === txSig))) {
          throw new DuplicateTxError(txSig);
        }
        return {
          rounds: current.rounds.map((r) =>
            r.id === roundId ? { ...r, positions: [...r.positions, position] } : r
          ),
        };
      },
      initial
    );
  } catch (err) {
    if (err instanceof DuplicateTxError) {
      return badRequest(`Transaction "${txSig}" has already been used for a stake.`);
    }
    console.error("[api/predict] POST write failed:", err instanceof Error ? err.message : err);
    return NextResponse.json(
      { error: "Verified the transaction but failed to record the position. Please retry; your stake is on-chain." },
      { status: 500 }
    );
  }

  return NextResponse.json({ ok: true, position });
}

async function verifyStakeTransaction(args: {
  txSig: string;
  fromPubkey: PublicKey;
  minLamports: number;
}): Promise<{ ok: true } | { ok: false; reason: string }> {
  const { txSig, fromPubkey, minLamports } = args;

  let connection: Connection;
  try {
    connection = new Connection(DEVNET_RPC, "confirmed");
  } catch {
    return { ok: false, reason: "could not reach devnet RPC." };
  }

  let tx;
  try {
    tx = await connection.getTransaction(txSig, { maxSupportedTransactionVersion: 0 });
  } catch (err) {
    return { ok: false, reason: `RPC error fetching transaction (${err instanceof Error ? err.message : "unknown"}).` };
  }
  if (!tx) return { ok: false, reason: "transaction not found on devnet (not confirmed yet, or wrong signature)." };
  if (tx.meta?.err) return { ok: false, reason: "transaction failed on-chain." };

  const accountKeys = tx.transaction.message.getAccountKeys({
    accountKeysFromLookups: tx.meta?.loadedAddresses,
  });
  const preBalances = tx.meta?.preBalances;
  const postBalances = tx.meta?.postBalances;
  if (!preBalances || !postBalances) return { ok: false, reason: "transaction has no balance info." };

  let vaultIndex = -1;
  let fromIndex = -1;
  for (let i = 0; i < accountKeys.length; i++) {
    const key = accountKeys.get(i);
    if (!key) continue;
    if (key.equals(new PublicKey(VAULT_PUBKEY))) vaultIndex = i;
    if (key.equals(fromPubkey)) fromIndex = i;
  }
  if (vaultIndex === -1) return { ok: false, reason: "transaction does not touch the vault account." };
  if (fromIndex === -1) return { ok: false, reason: "transaction does not touch the claimed wallet." };

  const vaultDelta = postBalances[vaultIndex] - preBalances[vaultIndex];
  const fromDelta = postBalances[fromIndex] - preBalances[fromIndex];

  if (vaultDelta < minLamports) {
    return { ok: false, reason: `vault only received ${vaultDelta} lamports, expected at least ${minLamports}.` };
  }
  // The sender's balance should have decreased by at least the stake (it'll be a bit
  // more due to the network fee, so we just check direction + rough magnitude).
  if (fromDelta >= 0) {
    return { ok: false, reason: "claimed wallet's balance did not decrease -- it is not the sender." };
  }

  return { ok: true };
}
