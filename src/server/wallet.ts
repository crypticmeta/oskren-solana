import { randomBytes, randomUUID } from "node:crypto";
import bs58 from "bs58";
import nacl from "tweetnacl";
import { z } from "zod";
import { ASSETS, createDemoState, isSolanaMint } from "../core";
import { walletImportIsReading } from "../core/wallet-import";
import { event, hasUnsettled } from "./commands";
import { AppError } from "./errors";
import { requireMutablePaperPortfolio } from "./automation-portfolio-guard";
import type { PoolClient } from "pg";
import { pool, table, transaction } from "./db";
import { createInitialState, lockedState, readState } from "./session";
import { MAINNET_GENESIS, hasUnresolvedTransactions } from "./live-policy";
import { solanaRpcUrl } from "./config";

import {
  resolveSolanaToken,
  SPL_TOKEN_PROGRAM,
  TOKEN_2022_PROGRAM,
} from "./token-catalog";
import type { AppState, Asset } from "../core/types";

const addressSchema = z
  .string()
  .min(32)
  .max(44)
  .refine((value) => {
    try {
      return bs58.decode(value).length === 32;
    } catch {
      return false;
    }
  }, "Invalid Solana address.");
const challengeSchema = z.object({ address: addressSchema }).strict();
const verifySchema = z
  .object({
    address: addressSchema,
    signature: z
      .string()
      .min(80)
      .max(100)
      .regex(/^[A-Za-z0-9+/]+={0,2}$/),
  })
  .strict();

export async function walletChallenge(
  sessionId: string,
  input: unknown,
  origin: string,
) {
  const { address } = challengeSchema.parse(input);
  const expiresAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const challengeText = [
    `${new URL(origin).host} requests a read-only Solana wallet login.`,
    "",
    `Address: ${address}`,
    `Origin: ${origin}`,
    `Nonce: ${randomBytes(24).toString("hex")}`,
    `Expires: ${expiresAt}`,
    "",
    "This signature proves wallet ownership. It authorizes no transfer, token approval, or automated trading.",
  ].join("\n");
  await lockedState(sessionId, async (_state, db) => {
    await db.query(
      `UPDATE ${table("sessions")} SET wallet_challenge=$2 WHERE id=$1`,
      [sessionId, JSON.stringify({ address, challengeText, expiresAt })],
    );
  });
  return { challengeText, expiresAt };
}

export async function verifyWallet(
  accountId: string,
  input: unknown,
  credentialId?: string,
) {
  const { address, signature } = verifySchema.parse(input);
  const result = await transaction(async (db) => {
    // Serialize first claims of a wallet before taking any workspace locks.
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", [
      `wallet-account:${address}`,
    ]);
    const owner = await db.query(
      `SELECT account_id FROM ${table("wallet_accounts")} WHERE wallet_address=$1`,
      [address],
    );
    const existingId = owner.rows[0]?.account_id as string | undefined;
    const accounts = await db.query(
      `SELECT id,wallet_challenge,state FROM ${table("sessions")}
      WHERE id=ANY($1::text[]) ORDER BY id FOR UPDATE`,
      [[...new Set([accountId, existingId].filter(Boolean))]],
    );
    const current = accounts.rows.find((row) => row.id === accountId);
    if (!current) throw new AppError(401, "Workspace not found.");
    const challenge = current.wallet_challenge;
    await db.query(
      `UPDATE ${table("sessions")} SET wallet_challenge=NULL WHERE id=$1`,
      [accountId],
    );
    if (
      !challenge ||
      challenge.address !== address ||
      Date.parse(challenge.expiresAt) <= Date.now()
    )
      return { invalid: true };
    const bytes = Buffer.from(signature, "base64");
    if (
      bytes.length !== 64 ||
      !nacl.sign.detached.verify(
        new TextEncoder().encode(challenge.challengeText),
        bytes,
        bs58.decode(address),
      )
    )
      return { invalid: true };
    const conflicts = await db.query(
      `SELECT wallet_address FROM ${table("wallet_account_conflicts")} WHERE wallet_address=$1`,
      [address],
    );
    if (conflicts.rowCount) return { conflict: true };
    const credentials = await db.query(
      `SELECT id FROM ${table("browser_credentials")}
        WHERE account_id=$1 AND revoked_at IS NULL
          AND ($2::text IS NULL OR id=$2) FOR UPDATE`,
      [accountId, credentialId || null],
    );
    if (credentials.rows.length !== 1) return { credentialMissing: true };
    const browserId = credentials.rows[0].id as string;
    const binding = await db.query(
      `SELECT wallet_address FROM ${table("wallet_accounts")} WHERE account_id=$1`,
      [accountId],
    );
    let targetId = existingId || accountId;
    let state: AppState;
    if (
      !existingId &&
      binding.rowCount &&
      binding.rows[0].wallet_address !== address
    ) {
      // Switching wallets opens its own durable workspace. Existing strategies,
      // holdings and reservations stay with the account that owns them.
      targetId = randomUUID();
      state = createInitialState(targetId);
      await db.query(
        `INSERT INTO ${table("sessions")}(id,token_hash,state,credentials_migrated)
          VALUES ($1,$2,$3,true)`,
        [targetId, randomBytes(32).toString("hex"), JSON.stringify(state)],
      );
    } else {
      state = accounts.rows.find((row) => row.id === targetId)!
        .state as AppState;
    }
    if (
      state.walletAddress !== address &&
      (hasUnsettled(state) || hasUnresolvedTransactions(state))
    )
      return { unsettled: true };
    if (state.walletAddress !== address) {
      try {
        await requireMutablePaperPortfolio(targetId, db);
      } catch (error) {
        if (error instanceof AppError) return { paperBusy: true };
        throw error;
      }
    }
    if (!existingId) {
      await db.query(
        `INSERT INTO ${table("wallet_accounts")}(wallet_address,account_id) VALUES ($1,$2)`,
        [address, targetId],
      );
    }
    const alreadyConnected = state.walletAddress === address;
    state.walletAddress = address;
    // Reauthentication must never replace an active strategy's balance snapshot
    // or reset its reservations, history or runtime state.
    if (!alreadyConnected) {
      if (
        state.portfolio?.source !== "wallet" ||
        state.portfolio.walletAddress !== address
      )
        state.portfolio = null;
      state.walletImport = {
        id: randomUUID(),
        address,
        status: "pending",
        phase: "verified",
      };
    }
    event(
      state,
      existingId ? "wallet.reauthenticated" : "wallet.verified",
      existingId
        ? "Restored access to your saved wallet workspace. Existing strategies continue independently of this login."
        : "Verified wallet ownership for read-only portfolio import. No spending authority was granted.",
    );
    await db.query(
      `UPDATE ${table("sessions")} SET state=$2,updated_at=now() WHERE id=$1`,
      [targetId, JSON.stringify(state)],
    );
    await db.query(
      `UPDATE ${table("browser_credentials")} SET account_id=$2 WHERE id=$1`,
      [browserId, targetId],
    );
    return { accountId: targetId };
  });
  if (result.paperBusy)
    throw new AppError(
      409,
      "Stop active Demo strategies and exit their acquired positions before replacing this practice portfolio.",
    );
  if (result.conflict)
    throw new AppError(
      409,
      "This wallet has multiple saved workspaces that need review before recovery. No balances or strategies were merged.",
    );
  if (result.unsettled)
    throw new AppError(
      409,
      "Finish or cancel the unfinished plan before replacing its portfolio with a wallet snapshot.",
    );
  if (result.credentialMissing)
    throw new AppError(
      401,
      "Browser access was revoked or could not be verified. Refresh and reconnect your wallet.",
    );
  if (result.invalid || !result.accountId)
    throw new AppError(
      401,
      "Wallet signature is invalid or the challenge expired. Request a new challenge.",
    );
  return readState(result.accountId);
}

export async function solanaRpc(method: string, params: unknown[]) {
  let url: URL;
  try {
    url = new URL(solanaRpcUrl());
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password
    )
      throw new Error();
  } catch {
    throw new AppError(
      503,
      "Oskren couldn’t connect to Solana. Please try again later.",
    );
  }
  let response: Response;
  try {
    response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
    });
  } catch {
    throw new AppError(
      502,
      "Solana network data is temporarily unavailable. Please try again shortly.",
    );
  }
  if (!response.ok)
    throw new AppError(
      502,
      "Solana network data is temporarily unavailable. Please try again shortly.",
    );
  let body;
  try {
    body = await response.json();
  } catch {
    throw new AppError(
      502,
      "We couldn’t read the latest Solana network data. Please try again.",
    );
  }
  if (!body || typeof body !== "object" || body.error || !("result" in body))
    throw new AppError(
      502,
      "We couldn’t read the latest Solana network data. Please try again.",
    );
  return body.result;
}

export async function readWalletTokenBalances(
  address: string,
  db: Pick<PoolClient, "query"> = pool,
) {
  addressSchema.parse(address);
  if ((await solanaRpc("getGenesisHash", [])) !== MAINNET_GENESIS)
    throw new AppError(
      409,
      "We couldn’t verify Solana mainnet. Wallet import and Live swaps are unavailable. Please try again later.",
    );
  const programs = [SPL_TOKEN_PROGRAM, TOKEN_2022_PROGRAM];
  const [classic, extended, native] = await Promise.all([
    ...programs.map((programId) =>
      solanaRpc("getTokenAccountsByOwner", [
        address,
        { programId },
        { encoding: "jsonParsed", commitment: "confirmed" },
      ]),
    ),
    solanaRpc("getBalance", [address, { commitment: "confirmed" }]),
  ]);
  if (!Number.isSafeInteger(native?.value) || native.value < 0)
    throw new AppError(
      502,
      "We couldn’t verify your SOL balance. Please try importing again.",
    );
  const groups = new Map<
    string,
    { amount: bigint; decimals: number; program: string; frozen: boolean }
  >();
  const seenAccounts = new Set<string>();
  for (const [index, result] of [classic, extended].entries()) {
    if (!Array.isArray(result?.value) || result.value.length > 10000)
      throw new AppError(
        502,
        "We couldn’t read your wallet’s token balances. No new balances were saved.",
      );
    for (const entry of result.value) {
      const info = entry?.account?.data?.parsed?.info;
      const amount = info?.tokenAmount?.amount;
      const decimals = info?.tokenAmount?.decimals;
      const mintValid =
        typeof info?.mint === "string" && isSolanaMint(info.mint);
      if (
        !mintValid ||
        typeof amount !== "string" ||
        !/^(0|[1-9]\d{0,19})$/.test(amount) ||
        BigInt(amount) > 18446744073709551615n ||
        !Number.isInteger(decimals) ||
        decimals < 0 ||
        decimals > 18 ||
        info.owner !== address ||
        entry.account.owner !== programs[index] ||
        !["initialized", "frozen"].includes(info.state)
      )
        throw new AppError(
          502,
          "We couldn’t verify a token account’s balance or owner. No new balances were saved. Please try importing again.",
        );
      if (typeof entry.pubkey === "string") {
        if (seenAccounts.has(entry.pubkey))
          throw new AppError(
            502,
            "Solana returned a repeated token account. No new balances were saved.",
          );
        seenAccounts.add(entry.pubkey);
      }
      if (amount === "0") continue;
      const existing = groups.get(info.mint);
      if (
        existing &&
        (existing.decimals !== decimals || existing.program !== programs[index])
      )
        throw new AppError(
          502,
          "Token accounts disagree about their mint identity. No new balances were saved.",
        );
      const total = (existing?.amount || 0n) + BigInt(amount);
      if (total > 18446744073709551615n)
        throw new AppError(
          502,
          "A token balance exceeds the supported atomic range.",
        );
      groups.set(info.mint, {
        amount: total,
        decimals,
        program: programs[index],
        frozen: existing?.frozen || info.state === "frozen",
      });
    }
  }
  const entries = [...groups.entries()];
  if (entries.length > 1000)
    throw new AppError(
      409,
      "This wallet contains too many token mints for one import. No new balances were saved.",
    );
  const resolved: Asset[] = new Array(entries.length);
  let next = 0;
  // Bound fan-out and serialize writes when an activation owns one transaction client.
  await Promise.all(
    Array.from(
      { length: Math.min(db === pool ? 6 : 1, entries.length) },
      async () => {
        while (next < entries.length) {
          const at = next++;
          const [mint, account] = entries[at];
          const asset = await resolveSolanaToken(mint, db);
          if (
            asset.decimals !== account.decimals ||
            asset.tokenProgram !== account.program
          )
            throw new AppError(
              502,
              "A token account does not match its mint’s verified decimals or program. No new balances were saved.",
            );
          resolved[at] = asset;
        }
      },
    ),
  );
  const balances: Record<string, string> = Object.fromEntries(
    ASSETS.filter((asset) => asset.canSell || asset.id === "usd-coin").map(
      (asset) => [asset.id, "0"],
    ),
  );
  balances.solana = String(native.value);
  const tokenRestrictions: Record<string, string> = {};
  const unavailable: { mint: string; reason: string }[] = [];
  resolved.forEach((asset, index) => {
    const [mint, account] = entries[index];
    balances[asset.id] = account.amount.toString();
    const reason = account.frozen
      ? "This wallet has frozen token accounts. Trading this token is unavailable until they are unfrozen."
      : asset.tokenProgram === TOKEN_2022_PROGRAM
        ? "Token-2022 holdings are visible, but trading this token program is not supported yet."
        : asset.tokenExtensions?.length
          ? "This token has unsupported transfer extensions."
          : undefined;
    if (reason) {
      tokenRestrictions[asset.id] = reason;
      unavailable.push({ mint, reason });
    }
  });
  return {
    balances,
    unsupported: unavailable.length,
    unavailable,
    assets: resolved,
    tokenRestrictions,
  };
}

export async function importWallet(sessionId: string) {
  const operation = await lockedState(sessionId, async (state, db) => {
    await requireMutablePaperPortfolio(sessionId, db);
    if (!state.walletAddress)
      throw new AppError(
        401,
        "Verify wallet ownership before importing balances.",
      );
    if (state.market.mode !== "live")
      throw new AppError(
        409,
        "Live market data is required before importing wallet balances.",
      );
    if (hasUnsettled(state) || hasUnresolvedTransactions(state))
      throw new AppError(
        409,
        "Finish or cancel the unfinished plan before refreshing your wallet balances.",
      );
    if (walletImportIsReading(state.walletImport))
      throw new AppError(
        409,
        "Wallet balances are already loading. Check wallet status before trying again.",
      );
    const current = {
      id: randomUUID(),
      address: state.walletAddress,
      status: "pending" as const,
      phase: "reading" as const,
      startedAt: new Date().toISOString(),
    };
    state.walletImport = current;
    if (
      state.portfolio?.source !== "wallet" ||
      state.portfolio.walletAddress !== current.address
    )
      state.portfolio = null;
    return current;
  });
  try {
    const { balances, unsupported, assets, tokenRestrictions } =
      await readWalletTokenBalances(operation.address);
    await lockedState(sessionId, async (state, db) => {
      await requireMutablePaperPortfolio(sessionId, db);
      if (
        state.walletAddress !== operation.address ||
        state.walletImport?.id !== operation.id ||
        hasUnsettled(state) ||
        hasUnresolvedTransactions(state) ||
        state.market.mode !== "live"
      )
        throw new AppError(
          409,
          "Your wallet or plan changed during import. Refresh and try again.",
        );
      const mergedAssets = new Map(
        [...ASSETS, ...state.assets, ...assets].map((asset) => [
          asset.id,
          asset,
        ]),
      );
      state.assets = [...mergedAssets.values()];
      state.portfolio = {
        tokenRestrictions,
        id: randomUUID(),
        snapshotAt: new Date().toISOString(),
        source: "wallet",
        walletAddress: operation.address,
        balances,
        reserved: {},
        paperUsdcAtomic: "0",
        paperModified: false,
      };
      state.walletImport = { ...operation, status: "ready" };
      event(
        state,
        "wallet.imported",
        `Your wallet balances are ready.${unsupported ? ` ${unsupported} token${unsupported === 1 ? " is" : "s are"} view-only.` : ""} Demo trades stay simulated; real swaps need a separate wallet approval.`,
      );
    });
  } catch (cause) {
    const message =
      cause instanceof AppError
        ? cause.message
        : "We couldn’t load your wallet balances. Please try again.";
    await lockedState(sessionId, async (state) => {
      if (
        state.walletAddress === operation.address &&
        state.walletImport?.id === operation.id
      )
        state.walletImport = { ...operation, status: "error", error: message };
    });
    throw cause instanceof AppError ? cause : new AppError(502, message);
  }
  return readState(sessionId);
}

export async function disconnectWallet(sessionId: string) {
  await lockedState(sessionId, async (state, db) => {
    await requireMutablePaperPortfolio(sessionId, db);
    if (hasUnsettled(state) || hasUnresolvedTransactions(state))
      throw new AppError(
        409,
        "Finish or cancel the unfinished plan before disconnecting your wallet.",
      );
    delete state.walletAddress;
    delete state.walletImport;
    state.portfolio = createDemoState(sessionId).portfolio;
    await db.query(
      `UPDATE ${table("sessions")} SET wallet_challenge=NULL WHERE id=$1`,
      [sessionId],
    );
    event(
      state,
      "wallet.disconnected",
      "Your wallet is disconnected. Demo trades and past activity remain recorded.",
    );
  });
  return readState(sessionId);
}
