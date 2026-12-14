import { randomUUID } from "node:crypto";
import Decimal from "decimal.js";
import { z } from "zod";
import {
  type Asset,
  type AppState,
  type ExitItem,
  type ExitRun,
  type LiveQuote,
  type Plan,
} from "../core";
import { event } from "./commands";
import { pool, table } from "./db";
import { AppError } from "./errors";
import {
  hasUnresolvedTransactions,
  MAINNET_GENESIS,
  requireWalletExecution,
  TOKEN_PROGRAM,
  USDC_MINT,
} from "./live-policy";
import { decodeSwapTransaction, verifySignedSwap } from "./live-transaction";
import { lockedState, readState } from "./session";
import { solanaRpc } from "./wallet";
import { reverifyTokenIdentity } from "./token-catalog";

import { checkedFlow, flowActions, updateFlowPlanStatus } from "./flow-plan";

const id = z.string().min(1).max(100);
const quoteInput = z
  .object({
    runId: id,
    itemId: id,
    slippageBps: z.number().int().min(1).max(300).default(50),
  })
  .strict();
const executeInput = z
  .object({
    quoteId: z.string().uuid(),
    signedTransaction: z.string().min(100).max(1800),
  })
  .strict();
const reconcileInput = z.object({ runId: id, itemId: id }).strict();
const atomic = z.string().regex(/^(0|[1-9]\d{0,19})$/);
type StoredQuote = LiveQuote & {
  requestId: string;
  runId: string;
  itemId: string;
  messageHash: string;
  lastValidBlockHeight: number;
  blockhash: string;
};
const MAX_PRICE_IMPACT_PERCENT = 1;
const MAX_NATIVE_COST = 10_000_000;
const FEE_RESERVE = 5_000_000;

async function mainnet() {
  if ((await solanaRpc("getGenesisHash", [])) !== MAINNET_GENESIS)
    throw new AppError(
      409,
      "We couldn’t verify Solana mainnet. Live swaps are unavailable. Please try again later.",
    );
}

function livePair(run: ExitRun, item: ExitItem, plan: Plan, assets: Asset[]) {
  const direction = item.direction || run.direction || "exit";
  const allocation = plan.allocations.find(
    (value) =>
      value.actionNodeId === item.actionNodeId &&
      value.assetId === item.assetId &&
      (value.direction || plan.direction || "exit") === direction,
  );
  const action = plan.flow
    ? flowActions(checkedFlow(plan.flow)).find(
        (node) => node.id === item.actionNodeId,
      )
    : undefined;
  const graphActionMatches = !plan.flow
    ? !item.actionNodeId
    : !!action &&
      action.assetIds.includes(item.assetId) &&
      (action.type === "buy" ? "entry" : "exit") === direction;
  const target = assets.find(
    (asset) => asset.id === item.assetId && asset.canSell && asset.mint,
  );
  const usdc = assets.find(
    (asset) => asset.id === "usd-coin" && asset.mint === USDC_MINT,
  );
  const inputAssetId = direction === "entry" ? "usd-coin" : item.assetId;
  if (
    !graphActionMatches ||
    (direction !== "entry" && direction !== "exit") ||
    (plan.direction !== "both" && (plan.direction || "exit") !== direction) ||
    !target ||
    !usdc ||
    !allocation ||
    allocation.saleAtomic !== item.quantityAtomic ||
    (item.inputAssetId || item.assetId) !== inputAssetId ||
    (allocation.inputAssetId || allocation.assetId) !== inputAssetId
  ) {
    throw new AppError(
      409,
      "The swap no longer matches this rule’s frozen allocation.",
    );
  }
  const inputAsset = direction === "entry" ? usdc : target;
  const outputAsset = direction === "entry" ? target : usdc;
  if (
    !inputAsset.mint ||
    !outputAsset.mint ||
    inputAsset.mint === outputAsset.mint
  )
    throw new AppError(409, "This swap pair is unsupported.");
  return {
    direction,
    inputAsset,
    outputAsset,
    inputMint: inputAsset.mint,
    outputMint: outputAsset.mint,
  };
}

function checkQuotePair(
  quote: StoredQuote,
  pair: ReturnType<typeof livePair>,
  item: ExitItem,
) {
  if (
    quote.inputMint !== pair.inputMint ||
    quote.outputMint !== pair.outputMint ||
    quote.inputAmount !== item.quantityAtomic ||
    (quote.direction && quote.direction !== pair.direction) ||
    (quote.inputAssetId && quote.inputAssetId !== pair.inputAsset.id) ||
    (quote.outputAssetId && quote.outputAssetId !== pair.outputAsset.id)
  ) {
    throw new AppError(
      409,
      "The quote no longer matches the approved rule. Request a fresh quote.",
    );
  }
}

function checkReservedInput(
  state: AppState,
  inputAssetId: string,
  quantity: string,
) {
  if (state.portfolio?.tokenRestrictions?.[inputAssetId])
    throw new AppError(409, state.portfolio.tokenRestrictions[inputAssetId]);
  if (
    !state.portfolio ||
    BigInt(state.portfolio.reserved[inputAssetId] || "0") < BigInt(quantity) ||
    BigInt(state.portfolio.balances[inputAssetId] || "0") < BigInt(quantity)
  )
    throw new AppError(
      409,
      "The frozen input balance is unavailable. Cancel the unfinished rule and import fresh balances.",
    );
}
function findItem(
  state: AppState,
  runId: string,
  itemId: string,
  requireMarket = true,
) {
  const wallet = requireMarket
    ? requireWalletExecution(state)
    : state.walletAddress;
  if (
    !wallet ||
    state.portfolio?.source !== "wallet" ||
    state.portfolio.walletAddress !== wallet
  )
    throw new AppError(
      409,
      "The submitted transaction belongs to a different wallet snapshot.",
    );
  const run = state.runs.find(
    (r) => r.id === runId && r.executionMode === "wallet",
  );
  const item = run?.items.find((i) => i.id === itemId);
  const plan = run && state.plans.find((p) => p.id === run.planId);
  if (!run || !item || !plan)
    throw new AppError(404, "Live rule item not found.");
  if (
    run.walletAddress !== wallet ||
    plan.executionMode !== "wallet" ||
    plan.status === "cancelled" ||
    plan.status === "draft"
  )
    throw new AppError(
      409,
      "This swap is not authorized for the verified wallet.",
    );
  const pair = livePair(run, item, plan, state.assets);
  if (requireMarket)
    for (const asset of [pair.inputAsset, pair.outputAsset]) {
      const reason = state.portfolio.tokenRestrictions?.[asset.id];
      if (reason) throw new AppError(409, reason);
    }
  return { wallet, run, item, plan, pair };
}
async function balance(wallet: string, asset: Asset) {
  const mint = asset.mint;
  const result = await solanaRpc("getTokenAccountsByOwner", [
    wallet,
    { mint },
    { encoding: "jsonParsed", commitment: "confirmed" },
  ]);
  if (!Array.isArray(result?.value))
    throw new AppError(
      502,
      "We couldn’t read the latest token balances. Please try again.",
    );
  let total = 0n;
  for (const account of result.value) {
    const info = account?.account?.data?.parsed?.info;
    const decimals = asset.decimals;
    if (
      info?.mint !== mint ||
      info?.owner !== wallet ||
      info?.state !== "initialized" ||
      account.account.owner !== TOKEN_PROGRAM ||
      info.tokenAmount?.decimals !== decimals ||
      !atomic.safeParse(info.tokenAmount?.amount).success
    )
      throw new AppError(
        502,
        "We couldn’t verify the balance of a selected token. No swap was submitted.",
      );
    total += BigInt(info.tokenAmount.amount);
  }
  return total;
}
async function checkBalances(
  wallet: string,
  asset: Asset,
  quantity: string,
  nativeCost = 0,
) {
  const [tokens, sol] = await Promise.all([
    balance(wallet, asset),
    solanaRpc("getBalance", [wallet, { commitment: "confirmed" }]),
  ]);
  if (tokens < BigInt(quantity))
    throw new AppError(
      409,
      "The wallet no longer has the frozen token amount. Cancel the unfinished plan and import a new snapshot.",
    );
  if (!Number.isSafeInteger(sol?.value) || sol.value < nativeCost + FEE_RESERVE)
    throw new AppError(
      409,
      "Keep enough SOL for the quoted fees, rent and the 0.005 SOL fee reserve.",
    );
}
function jupiterHeaders(): Record<string, string> {
  return {
    ...(process.env.JUPITER_API_KEY
      ? { "x-api-key": process.env.JUPITER_API_KEY }
      : {}),
    "Content-Type": "application/json",
  };
}
async function jupiterOrder(
  wallet: string,
  inputMint: string,
  outputMint: string,
  quantity: string,
  slippageBps: number,
) {
  const url = new URL("https://api.jup.ag/swap/v2/order");
  for (const [key, value] of Object.entries({
    inputMint,
    outputMint,
    amount: quantity,
    taker: wallet,
    swapMode: "ExactIn",
    slippageBps: String(slippageBps),
    excludeRouters: "jupiterz",
    maxSupportedTransactionVersion: "0",
    priorityFeeLamports: "100000",
    broadcastFeeType: "maxCap",
  }))
    url.searchParams.set(key, value);
  let response: Response;
  try {
    response = await fetch(url, {
      headers: jupiterHeaders(),
      signal: AbortSignal.timeout(12000),
      cache: "no-store",
      redirect: "error",
    });
  } catch {
    throw new AppError(
      502,
      "Jupiter could not provide a quote. No transaction was submitted.",
    );
  }
  if (!response.ok)
    throw new AppError(
      502,
      `Jupiter quote failed (${response.status}). Check API access or try again shortly. No transaction was submitted.`,
    );
  try {
    return await response.json();
  } catch {
    throw new AppError(502, "Jupiter returned an invalid quote response.");
  }
}
function checkOrder(
  order: Record<string, unknown>,
  wallet: string,
  inputMint: string,
  outputMint: string,
  quantity: string,
  slippageBps: number,
) {
  if (
    order.inputMint !== inputMint ||
    order.outputMint !== outputMint ||
    order.inAmount !== quantity ||
    order.taker !== wallet ||
    order.swapMode !== "ExactIn" ||
    order.slippageBps !== slippageBps ||
    order.signatureFeePayer !== wallet ||
    order.gasless === true ||
    !["metis", "dflow", "okx"].includes(String(order.router)) ||
    order.transactionVersion !== 0
  )
    throw new AppError(
      502,
      "The quote did not match the authorized mainnet swap. Sponsored or unsupported routes are excluded.",
    );
  const out = atomic.safeParse(order.outAmount),
    min = atomic.safeParse(order.otherAmountThreshold);
  if (
    !out.success ||
    !min.success ||
    BigInt(out.data) <= 0n ||
    BigInt(min.data) <= 0n ||
    BigInt(min.data) > BigInt(out.data) ||
    BigInt(min.data) < (BigInt(out.data) * BigInt(10000 - slippageBps)) / 10000n
  )
    throw new AppError(502, "The quote has invalid output or slippage bounds.");
  const impact =
    typeof order.priceImpact === "number"
      ? order.priceImpact
      : typeof order.priceImpactPct === "string"
        ? Number(order.priceImpactPct) * 100
        : NaN;
  if (!Number.isFinite(impact) || Math.abs(impact) > MAX_PRICE_IMPACT_PERCENT)
    throw new AppError(
      409,
      "The quote exceeds the 1% price-impact limit or has unavailable price-impact data.",
    );
  const feeNames = [
    "signatureFeeLamports",
    "prioritizationFeeLamports",
    "rentFeeLamports",
  ] as const;
  let nativeCost = 0;
  for (const name of feeNames) {
    const value = order[name];
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
      throw new AppError(502, "The quote has invalid fee data.");
    nativeCost += value;
  }
  if (
    nativeCost > MAX_NATIVE_COST ||
    typeof order.feeBps !== "number" ||
    !Number.isInteger(order.feeBps) ||
    order.feeBps < 0 ||
    order.feeBps > 100
  )
    throw new AppError(409, "The quote exceeds the supported fee limits.");
  const lastValidBlockHeight = Number(order.lastValidBlockHeight);
  if (
    !Number.isSafeInteger(lastValidBlockHeight) ||
    lastValidBlockHeight <= 0 ||
    typeof order.transaction !== "string" ||
    !order.transaction ||
    typeof order.requestId !== "string" ||
    order.requestId.length > 200
  )
    throw new AppError(
      502,
      "Jupiter could not construct a supported transaction. Check balances and available SOL.",
    );
  const decoded = decodeSwapTransaction(order.transaction, wallet);
  if (
    Object.values(decoded.transaction.signatures).some((signature) =>
      signature?.some((byte) => byte !== 0),
    )
  )
    throw new AppError(
      502,
      "The routing provider returned a signed transaction instead of an unsigned quote.",
    );
  return {
    impact,
    nativeCost,
    lastValidBlockHeight,
    decoded,
    outAmount: out.data,
    minOutAmount: min.data,
  };
}

async function preflightSwap(quote: StoredQuote): Promise<number> {
  const simulation = await solanaRpc("simulateTransaction", [
    quote.transactionBase64,
    {
      encoding: "base64",
      commitment: "confirmed",
      sigVerify: false,
      replaceRecentBlockhash: false,
    },
  ]);
  const meta = simulation?.value;
  if (!meta || meta.err !== null)
    throw new AppError(
      409,
      "This swap couldn’t pass its safety checks. No transaction was submitted. Request a fresh quote and check your token balance and SOL fees.",
    );
  if (
    !Array.isArray(meta.preTokenBalances) ||
    !Array.isArray(meta.postTokenBalances) ||
    !Array.isArray(meta.preBalances) ||
    !Array.isArray(meta.postBalances)
  )
    throw new AppError(
      503,
      "We couldn’t verify this swap safely. No transaction was submitted. Please try again later.",
    );
  const rows = [...meta.preTokenBalances, ...meta.postTokenBalances];
  if (
    rows.some(
      (row) => typeof row?.mint !== "string" || typeof row?.owner !== "string",
    )
  )
    throw new AppError(
      503,
      "We couldn’t verify the token balances for this swap. No transaction was submitted. Please try again later.",
    );
  const inputDebit =
    tokenTotal(meta.preTokenBalances, quote.walletAddress, quote.inputMint) -
    tokenTotal(meta.postTokenBalances, quote.walletAddress, quote.inputMint);
  const outputCredit =
    tokenTotal(meta.postTokenBalances, quote.walletAddress, quote.outputMint) -
    tokenTotal(meta.preTokenBalances, quote.walletAddress, quote.outputMint);
  if (
    inputDebit !== BigInt(quote.inputAmount) ||
    outputCredit < BigInt(quote.minOutAmount)
  )
    throw new AppError(
      409,
      "We couldn’t verify the approved token amount and minimum received. No transaction was submitted. Request a fresh quote.",
    );
  for (const mint of new Set(
    rows
      .filter((row) => row.owner === quote.walletAddress)
      .map((row) => String(row.mint)),
  )) {
    if (
      mint !== quote.inputMint &&
      tokenTotal(meta.preTokenBalances, quote.walletAddress, mint) >
        tokenTotal(meta.postTokenBalances, quote.walletAddress, mint)
    )
      throw new AppError(
        409,
        "This quote would spend another token from your wallet. It was rejected before submission.",
      );
  }
  const pre = meta.preBalances[0],
    post = meta.postBalances[0];
  if (
    !Number.isSafeInteger(pre) ||
    !Number.isSafeInteger(post) ||
    pre < 0 ||
    post < 0
  )
    throw new AppError(
      503,
      "We couldn’t verify your expected SOL balance after this swap. No transaction was submitted. Please try again later.",
    );
  const nativeDebit = Math.max(0, pre - post);
  if (nativeDebit > MAX_NATIVE_COST || post < FEE_RESERVE)
    throw new AppError(
      409,
      "The estimated costs exceed 0.01 SOL, or would leave less than the 0.005 SOL fee reserve. No transaction was submitted.",
    );
  return nativeDebit;
}

export async function quoteLive(
  sessionId: string,
  input: unknown,
): Promise<LiveQuote> {
  const request = quoteInput.parse(input);
  return lockedState(sessionId, async (state, db) => {
    const { wallet, run, item, pair } = findItem(
      state,
      request.runId,
      request.itemId,
    );
    if (hasUnresolvedTransactions(state))
      throw new AppError(
        409,
        "Reconcile the outstanding transaction before approving another token.",
      );
    if (!["awaiting_approval", "failed"].includes(item.status))
      throw new AppError(409, "This item cannot receive another quote.");
    if (
      !atomic.safeParse(item.quantityAtomic).success ||
      BigInt(item.quantityAtomic) <= 0n ||
      BigInt(item.quantityAtomic) > 18446744073709551615n
    )
      throw new AppError(409, "Unsupported live swap target or amount.");
    checkReservedInput(state, pair.inputAsset.id, item.quantityAtomic);
    if (
      pair.direction === "entry" &&
      BigInt(item.quantityAtomic) > 10_000_000_000n
    )
      throw new AppError(
        409,
        "This supervised MVP limits each entry swap to 10,000 USDC. Cancel and create a smaller allocation.",
      );
    await mainnet();
    await Promise.all([
      reverifyTokenIdentity(pair.inputAsset),
      reverifyTokenIdentity(pair.outputAsset),
    ]);
    await checkBalances(wallet, pair.inputAsset, item.quantityAtomic);
    const order = await jupiterOrder(
      wallet,
      pair.inputMint,
      pair.outputMint,
      item.quantityAtomic,
      request.slippageBps,
    );
    if (!order || typeof order !== "object")
      throw new AppError(502, "Jupiter returned invalid quote data.");
    const checked = checkOrder(
      order,
      wallet,
      pair.inputMint,
      pair.outputMint,
      item.quantityAtomic,
      request.slippageBps,
    );
    const tradeUsd = new Decimal(
      pair.direction === "entry" ? item.quantityAtomic : checked.outAmount,
    ).div(1_000_000);
    if (tradeUsd.gt(10000))
      throw new AppError(
        409,
        "This supervised MVP limits each swap to 10,000 USDC. Cancel and create a smaller allocation.",
      );
    await checkBalances(
      wallet,
      pair.inputAsset,
      item.quantityAtomic,
      checked.nativeCost,
    );
    const height = await solanaRpc("getBlockHeight", [
      { commitment: "confirmed" },
    ]);
    if (!Number.isSafeInteger(height) || height >= checked.lastValidBlockHeight)
      throw new AppError(
        409,
        "The quote already expired. Request a fresh quote.",
      );
    const quote: StoredQuote = {
      quoteId: randomUUID(),
      runId: run.id,
      itemId: item.id,
      transactionBase64: order.transaction,
      walletAddress: wallet,
      network: "solana:mainnet",
      direction: pair.direction,
      inputAssetId: pair.inputAsset.id,
      outputAssetId: pair.outputAsset.id,
      inputMint: pair.inputMint,
      outputMint: pair.outputMint,
      inputAmount: item.quantityAtomic,
      outAmount: checked.outAmount,
      minOutAmount: checked.minOutAmount,
      slippageBps: request.slippageBps,
      priceImpactPct: String(checked.impact),
      feeBps: order.feeBps,
      signatureFeeLamports: order.signatureFeeLamports,
      priorityFeeLamports: order.prioritizationFeeLamports,
      rentFeeLamports: order.rentFeeLamports,
      expiresAt: new Date(Date.now() + 45000).toISOString(),
      requestId: order.requestId,
      messageHash: checked.decoded.messageHash,
      lastValidBlockHeight: checked.lastValidBlockHeight,
      blockhash: checked.decoded.message.lifetimeToken,
    };
    quote.simulatedNativeDebitLamports = await preflightSwap(quote);
    quote.expiresAt = new Date(Date.now() + 45000).toISOString();
    await db.query(
      `UPDATE ${table("live_quotes")} SET status='superseded',updated_at=now() WHERE session_id=$1 AND item_id=$2 AND status='ready'`,
      [sessionId, item.id],
    );
    await db.query(
      `INSERT INTO ${table("live_quotes")}(id,session_id,run_id,item_id,payload) VALUES($1,$2,$3,$4,$5)`,
      [quote.quoteId, sessionId, run.id, item.id, JSON.stringify(quote)],
    );
    item.status = "awaiting_approval";
    delete item.error;
    updateRun(state, run);
    const {
      requestId,
      messageHash,
      lastValidBlockHeight,
      blockhash,
      runId,
      itemId,
      ...publicQuote
    } = quote;
    return publicQuote;
  });
}

function updateRun(state: AppState, run: ExitRun) {
  const plan = state.plans.find((p) => p.id === run.planId)!;
  const monitoringPaused = plan.status === "paused";
  if (run.items.some((i) => i.status === "outcome_unknown")) {
    run.status = "outcome_unknown";
    plan.status = "triggered";
  } else if (run.items.some((i) => i.status === "submitted")) {
    run.status = "submitted";
    plan.status = "triggered";
  } else if (run.items.every((i) => i.status === "confirmed")) {
    run.status = "confirmed";
    plan.status = "completed";
  } else if (run.items.some((i) => i.status === "failed")) {
    run.status = run.items.some((i) => i.status === "confirmed")
      ? "partial"
      : "failed";
    plan.status = run.status;
  } else {
    run.status = "awaiting_approval";
    plan.status = "triggered";
  }
  updateFlowPlanStatus(state, plan, monitoringPaused);
  run.updatedAt = new Date().toISOString();
  plan.updatedAt = run.updatedAt;
}

export async function executeLive(sessionId: string, input: unknown) {
  const request = executeInput.parse(input);
  const submission = await lockedState(sessionId, async (state, db) => {
    const row = await db.query(
      `SELECT payload,status FROM ${table("live_quotes")} WHERE id=$1 AND session_id=$2 FOR UPDATE`,
      [request.quoteId, sessionId],
    );
    if (!row.rowCount) throw new AppError(404, "Quote not found.");
    const quote = row.rows[0].payload as StoredQuote;
    const { wallet, run, item, pair } = findItem(
      state,
      quote.runId,
      quote.itemId,
    );
    if (row.rows[0].status !== "ready") {
      if (
        ["submitted", "outcome_unknown", "confirmed", "failed"].includes(
          row.rows[0].status,
        )
      )
        return null;
      throw new AppError(
        409,
        "This quote was superseded. Request a fresh quote.",
      );
    }
    if (hasUnresolvedTransactions(state) || item.status !== "awaiting_approval")
      throw new AppError(409, "This item is no longer ready for approval.");
    checkQuotePair(quote, pair, item);
    checkReservedInput(state, pair.inputAsset.id, item.quantityAtomic);
    if (
      quote.walletAddress !== wallet ||
      Date.parse(quote.expiresAt) <= Date.now()
    )
      throw new AppError(
        409,
        "The quote expired or belongs to a different wallet. Request a fresh quote.",
      );
    const signature = verifySignedSwap(
      quote.transactionBase64,
      request.signedTransaction,
      wallet,
      quote.messageHash,
    );
    await mainnet();
    await Promise.all([
      reverifyTokenIdentity(pair.inputAsset),
      reverifyTokenIdentity(pair.outputAsset),
    ]);
    await checkBalances(
      wallet,
      pair.inputAsset,
      quote.inputAmount,
      quote.signatureFeeLamports +
        quote.priorityFeeLamports +
        quote.rentFeeLamports,
    );
    const height = await solanaRpc("getBlockHeight", [
      { commitment: "confirmed" },
    ]);
    if (!Number.isSafeInteger(height) || height >= quote.lastValidBlockHeight)
      throw new AppError(
        409,
        "The transaction expired before submission. Request a fresh quote.",
      );
    // The owner's signature was verified locally against these exact message
    // bytes. Simulate only the unsigned quote: an RPC can broadcast executable
    // signed bytes, which must not leave the process before the outbox commits.
    await preflightSwap(quote);
    if (Date.parse(quote.expiresAt) <= Date.now())
      throw new AppError(
        409,
        "The quote expired during validation. Request a fresh quote.",
      );
    item.status = "submitted";
    item.transactionSignature = signature;
    item.explorerUrl = `https://solscan.io/tx/${signature}`;
    delete item.error;
    item.attempts.push({
      at: new Date().toISOString(),
      outcome: "submitted",
      executionMode: "wallet",
      dataSource: "live",
      transactionSignature: signature,
    });
    updateRun(state, run);
    await db.query(
      `UPDATE ${table("live_quotes")} SET status='submitted',transaction_signature=$2,
       signed_transaction=$3,next_dispatch_at=now(),updated_at=now() WHERE id=$1`,
      [quote.quoteId, signature, request.signedTransaction],
    );
    event(
      state,
      "live.submitted",
      "Wallet approval received. Submission is being attempted; confirmation is not yet known.",
      { runId: run.id, planId: run.planId },
    );
    return { quote, signature };
  });
  if (!submission) return readState(sessionId);
  // The durable record now owns delivery. If the process stops here, a worker
  // resumes the same signed transaction; it never needs another wallet prompt.
  const claim = await claimLiveDispatch(submission.quote.quoteId);
  if (claim) await dispatchLiveClaim(claim, true);
  return readState(sessionId);
}

type LiveDispatchClaim = {
  id: string;
  session_id: string;
  payload: StoredQuote;
  transaction_signature: string;
  signed_transaction: string | null;
  dispatch_attempts: number;
  dispatch_lease_token: string;
};

async function claimLiveDispatch(
  quoteId?: string,
): Promise<LiveDispatchClaim | null> {
  const lease = randomUUID();
  const result = await pool.query(
    `WITH candidate AS (
      SELECT id FROM ${table("live_quotes")}
      WHERE status IN ('submitted','outcome_unknown')
        AND next_dispatch_at<=now()
        AND (dispatch_lease_until IS NULL OR dispatch_lease_until<=now())
        ${quoteId ? "AND id=$2" : ""}
      ORDER BY next_dispatch_at,id FOR UPDATE SKIP LOCKED LIMIT 1
    ) UPDATE ${table("live_quotes")} q
      SET dispatch_lease_token=$1,dispatch_lease_until=now()+interval '120 seconds'
      FROM candidate WHERE q.id=candidate.id
      RETURNING q.id,q.session_id,q.payload,q.transaction_signature,q.signed_transaction,
        q.dispatch_attempts,q.dispatch_lease_token`,
    quoteId ? [lease, quoteId] : [lease],
  );
  return result.rows[0] || null;
}

async function dispatchLiveClaim(claim: LiveDispatchClaim, initial = false) {
  let attempts = claim.dispatch_attempts;
  let delaySeconds = 10;
  const quote = claim.payload;
  try {
    // A recovered attempt may have landed before the previous process stopped.
    // Observe that signature before considering another delivery of its bytes.
    const disposition = initial
      ? "pending"
      : await reconcileLiveRecord(claim.session_id, {
          runId: quote.runId,
          itemId: quote.itemId,
        });
    if (disposition !== "pending") return;
    await mainnet();
    const height = await solanaRpc("getBlockHeight", [
      { commitment: "confirmed" },
    ]);
    if (!Number.isSafeInteger(height) || height < 0)
      throw new Error("Block height unavailable.");
    if (
      !claim.signed_transaction ||
      height >= quote.lastValidBlockHeight ||
      attempts >= 12
    ) {
      // An expired blockhash or an absent RPC status does not prove that an
      // earlier delivery failed. Keep its reservation and reconcile later.
      delaySeconds = 60;
      return;
    }
    if (
      verifySignedSwap(
        quote.transactionBase64,
        claim.signed_transaction,
        quote.walletAddress,
        quote.messageHash,
      ) !== claim.transaction_signature
    )
      throw new Error("Stored transaction signature mismatch.");
    const admitted = await pool.query(
      `UPDATE ${table("live_quotes")} SET dispatch_attempts=dispatch_attempts+1,
       last_dispatch_at=now() WHERE id=$1 AND dispatch_lease_token=$2
       AND dispatch_lease_until>now() AND status IN ('submitted','outcome_unknown') RETURNING dispatch_attempts`,
      [claim.id, claim.dispatch_lease_token],
    );
    if (!admitted.rowCount) return;
    attempts = admitted.rows[0].dispatch_attempts;
    let result: { signature?: string; code?: number };
    try {
      const response = await fetch("https://api.jup.ag/swap/v2/execute", {
        method: "POST",
        headers: jupiterHeaders(),
        body: JSON.stringify({
          signedTransaction: claim.signed_transaction,
          requestId: quote.requestId,
          lastValidBlockHeight: quote.lastValidBlockHeight,
        }),
        signal: AbortSignal.timeout(12000),
        cache: "no-store",
        redirect: "error",
      });
      if (!response.ok) throw new Error("Submission response unavailable.");
      result = await response.json();
    } catch {
      result = { code: -1 };
    }
    // Jupiter's cached order can disappear before the signed transaction's
    // blockhash expires. These routes are fully signed (RFQ is excluded), so
    // the exact approved bytes remain deliverable through the verified RPC.
    if (result.code === -1) {
      const signature = await solanaRpc("sendTransaction", [
        claim.signed_transaction,
        {
          encoding: "base64",
          skipPreflight: false,
          preflightCommitment: "confirmed",
          maxRetries: 2,
        },
      ]);
      if (signature !== claim.transaction_signature)
        throw new Error("RPC returned another signature.");
    }
    // Provider success is not accounting evidence. Only chain reconciliation
    // below can release reservations or record received tokens.
    if (result.signature && result.signature !== claim.transaction_signature)
      throw new Error("Submission returned another signature.");
  } catch {
    await markUnknown(
      claim.session_id,
      quote,
      "Submission or confirmation is uncertain. Automatic recovery will check the original transaction; its funds remain reserved.",
    );
  } finally {
    try {
      await reconcileLiveRecord(claim.session_id, {
        runId: quote.runId,
        itemId: quote.itemId,
      });
    } catch {
      await markUnknown(
        claim.session_id,
        quote,
        "We couldn’t verify this transaction yet. Automatic recovery will keep checking its original signature.",
      );
    }
    const backoff = Math.min(
      60,
      Math.max(delaySeconds, 5 * 2 ** Math.min(attempts, 4)),
    );
    await pool.query(
      `UPDATE ${table("live_quotes")} SET dispatch_lease_token=NULL,dispatch_lease_until=NULL,
       next_dispatch_at=now()+make_interval(secs => $3::int)
       WHERE id=$1 AND dispatch_lease_token=$2`,
      [claim.id, claim.dispatch_lease_token, backoff],
    );
  }
}

/** Deliver and reconcile approved transactions without any browser activity. */
export async function processLiveOutbox(
  limit = 5,
): Promise<{ processed: number }> {
  if (!Number.isInteger(limit) || limit < 1 || limit > 100)
    throw new Error("Invalid live dispatch batch size.");
  let processed = 0;
  const startedAt = Date.now();
  while (processed < limit && Date.now() - startedAt < 20000) {
    const claim = await claimLiveDispatch();
    if (!claim) break;
    await dispatchLiveClaim(claim);
    processed++;
  }
  return { processed };
}

async function markUnknown(
  sessionId: string,
  quote: StoredQuote,
  reason: string,
) {
  await lockedState(sessionId, async (state, db) => {
    const run = state.runs.find((r) => r.id === quote.runId);
    const item = run?.items.find((i) => i.id === quote.itemId);
    if (
      !run ||
      !item ||
      item.status === "confirmed" ||
      item.status === "failed"
    )
      return;
    item.status = "outcome_unknown";
    item.error = reason;
    updateRun(state, run);
    await db.query(
      `UPDATE ${table("live_quotes")} SET status='outcome_unknown',updated_at=now() WHERE id=$1 AND status<>'confirmed'`,
      [quote.quoteId],
    );
  });
}

function tokenTotal(rows: unknown, wallet: string, mint: string): bigint {
  if (!Array.isArray(rows))
    throw new Error("Token balance metadata is unavailable.");
  let total = 0n;
  for (const row of rows)
    if (row?.owner === wallet && row?.mint === mint) {
      if (!atomic.safeParse(row.uiTokenAmount?.amount).success)
        throw new Error("Token amount metadata is invalid.");
      total += BigInt(row.uiTokenAmount.amount);
    }
  return total;
}

async function reconcileLiveRecord(sessionId: string, input: unknown) {
  const request = reconcileInput.parse(input);
  return lockedState(sessionId, async (state, db) => {
    const { wallet, run, item, pair } = findItem(
      state,
      request.runId,
      request.itemId,
      false,
    );
    if (item.status === "confirmed" || item.status === "failed")
      return "settled" as const;
    if (
      !["submitted", "outcome_unknown"].includes(item.status) ||
      !item.transactionSignature
    )
      throw new AppError(
        409,
        "No submitted transaction is recorded for this item.",
      );
    const rows = await db.query(
      `SELECT id,payload FROM ${table("live_quotes")} WHERE session_id=$1 AND item_id=$2 AND transaction_signature=$3 ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
      [sessionId, item.id, item.transactionSignature],
    );
    if (!rows.rowCount)
      throw new AppError(
        409,
        "The approved transaction record is unavailable.",
      );
    const quote = rows.rows[0].payload as StoredQuote;
    checkQuotePair(quote, pair, item);
    await mainnet();
    const statuses = await solanaRpc("getSignatureStatuses", [
      [item.transactionSignature],
      { searchTransactionHistory: true },
    ]);
    const status = statuses?.value?.[0];
    if (
      !status ||
      !["confirmed", "finalized"].includes(status.confirmationStatus)
    ) {
      item.status = "outcome_unknown";
      item.error =
        "This transaction is not confirmed yet. Check its status again before sending a replacement.";
      await db.query(
        `UPDATE ${table("live_quotes")} SET status='outcome_unknown',updated_at=now() WHERE id=$1`,
        [quote.quoteId],
      );
      updateRun(state, run);
      return "pending" as const;
    }
    if (status.err) {
      item.status = "failed";
      item.error =
        "The transaction failed onchain. Its token transfer was rolled back; a fresh quote may be requested. Network fees may still have been charged.";
      item.attempts.push({
        at: new Date().toISOString(),
        outcome: "failed",
        executionMode: "wallet",
        dataSource: "live",
        transactionSignature: item.transactionSignature,
        reason: item.error,
      });
      await db.query(
        `UPDATE ${table("live_quotes")} SET status='failed',updated_at=now() WHERE id=$1`,
        [quote.quoteId],
      );
      updateRun(state, run);
      return "settled" as const;
    }
    const chain = await solanaRpc("getTransaction", [
      item.transactionSignature,
      {
        encoding: "base64",
        commitment: "confirmed",
        maxSupportedTransactionVersion: 0,
      },
    ]);
    try {
      if (
        !chain ||
        chain.meta?.err !== null ||
        !Array.isArray(chain.transaction) ||
        typeof chain.transaction[0] !== "string"
      )
        throw new Error();
      const onchain = decodeSwapTransaction(chain.transaction[0], wallet);
      if (
        onchain.messageHash !== quote.messageHash ||
        verifySignedSwap(
          quote.transactionBase64,
          chain.transaction[0],
          wallet,
          quote.messageHash,
        ) !== item.transactionSignature
      )
        throw new Error();
      const inputDebit =
        tokenTotal(chain.meta.preTokenBalances, wallet, quote.inputMint) -
        tokenTotal(chain.meta.postTokenBalances, wallet, quote.inputMint);
      const outputCredit =
        tokenTotal(chain.meta.postTokenBalances, wallet, quote.outputMint) -
        tokenTotal(chain.meta.preTokenBalances, wallet, quote.outputMint);
      if (
        inputDebit !== BigInt(item.quantityAtomic) ||
        outputCredit < BigInt(quote.minOutAmount) ||
        outputCredit <= 0n
      )
        throw new Error();
      if (
        !state.portfolio ||
        BigInt(state.portfolio.reserved[pair.inputAsset.id] || "0") <
          inputDebit ||
        BigInt(state.portfolio.balances[pair.inputAsset.id] || "0") < inputDebit
      )
        throw new Error();
      const rows = [
        ...chain.meta.preTokenBalances,
        ...chain.meta.postTokenBalances,
      ];
      if (
        rows.some(
          (row) =>
            typeof row?.mint !== "string" || typeof row?.owner !== "string",
        )
      )
        throw new Error();
      for (const mint of new Set(
        rows
          .filter((row) => row.owner === wallet)
          .map((row) => String(row.mint)),
      )) {
        if (
          mint !== quote.inputMint &&
          tokenTotal(chain.meta.preTokenBalances, wallet, mint) >
            tokenTotal(chain.meta.postTokenBalances, wallet, mint)
        )
          throw new Error();
      }
      item.status = "confirmed";
      item.confirmedAt = new Date().toISOString();
      item.confirmedInputAtomic = inputDebit.toString();
      item.confirmedOutputAtomic = outputCredit.toString();
      item.receivedAtomic = outputCredit.toString();
      if (pair.direction === "exit")
        item.proceedsUsdcAtomic = outputCredit.toString();
      delete item.error;
      if (state.portfolio) {
        const previous = BigInt(
          state.portfolio.balances[pair.inputAsset.id] || "0",
        );
        state.portfolio.balances[pair.inputAsset.id] = (
          previous > inputDebit ? previous - inputDebit : 0n
        ).toString();
        const held = BigInt(
          state.portfolio.reserved[pair.inputAsset.id] || "0",
        );
        state.portfolio.reserved[pair.inputAsset.id] = (
          held > inputDebit ? held - inputDebit : 0n
        ).toString();
        state.portfolio.balances[pair.outputAsset.id] = (
          BigInt(state.portfolio.balances[pair.outputAsset.id] || "0") +
          outputCredit
        ).toString();
      }
      item.attempts.push({
        at: item.confirmedAt,
        outcome: "confirmed",
        executionMode: "wallet",
        dataSource: "live",
        transactionSignature: item.transactionSignature,
        ...(pair.direction === "entry"
          ? {
              receivedAtomic: outputCredit.toString(),
              spentUsdcAtomic: inputDebit.toString(),
            }
          : { proceedsUsdcAtomic: outputCredit.toString() }),
      });
      await db.query(
        `UPDATE ${table("live_quotes")} SET status='confirmed',updated_at=now() WHERE id=$1`,
        [quote.quoteId],
      );
      event(
        state,
        "live.confirmed",
        "Solana confirmed the swap, and the token amounts received were verified.",
        { runId: run.id, planId: run.planId },
      );
    } catch {
      item.status = "outcome_unknown";
      item.error =
        "Solana reports this transaction as confirmed, but we couldn’t verify the token amounts. Review it and check its status again before sending another swap.";
      await db.query(
        `UPDATE ${table("live_quotes")} SET status='outcome_unknown',updated_at=now() WHERE id=$1`,
        [quote.quoteId],
      );
    }
    updateRun(state, run);
    return item.status === "confirmed"
      ? ("settled" as const)
      : ("unverified" as const);
  });
}

export async function reconcileLive(sessionId: string, input: unknown) {
  await reconcileLiveRecord(sessionId, input);
  return readState(sessionId);
}
