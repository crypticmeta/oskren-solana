import type { FlowGraph } from "./flow";

export type MarketMode = "replay" | "live";
export type SaleBasisPoints = 2500 | 5000 | 10000;
export type ExecutionMode = "paper" | "wallet";
export type TradeDirection = "entry" | "exit";
export type RuleDirection = TradeDirection | "both";

export interface Asset {
  tokenProgram?: string;
  tokenExtensions?: string[];
  coingeckoId?: string;
  verifiedAt?: string;
  id: string;
  imageUrl?: string;
  symbol: string;
  name: string;
  mint: string | null;
  decimals: number;
  canSell: boolean;
}

export interface PriceObservation {
  assetId: string;
  priceUsd: string | null;
  observedAt: string | null;
  fetchedAt: string;
  source: "replay" | "coingecko";
  /** Optional provider metrics; absence never implies zero. */
  metrics?: {
    market_cap_usd?: string;
    volume_24h_usd?: string;
    change_24h_pct?: string;
  };
}

export type Prices = Record<string, PriceObservation>;

export interface Portfolio {
  /** Wallet-specific restrictions do not change a mint’s global capabilities. */
  tokenRestrictions?: Record<string, string>;
  paperModified?: boolean;
  id: string;
  snapshotAt: string;
  source: "replay" | "wallet";
  walletAddress?: string;
  balances: Record<string, string>;
  reserved: Record<string, string>;
  paperUsdcAtomic: string;
}

export interface Basket {
  id: string;
  name: string;
  version: number;
  assetIds: string[];
  createdAt: string;
}

export interface Condition {
  signalId: string;
  operator: "lte" | "gte";
  threshold: string;
}

export interface EvaluationResult {
  outcome: "true" | "false" | "unknown";
  reason: string;
  observedPriceUsd?: string;
  observedAt?: string;
  evaluatedAt: string;
}

export interface PlanAllocation {
  actionNodeId?: string;
  direction?: TradeDirection;
  assetId: string;
  inputAssetId?: string;
  allocatedAtomic: string;
  saleAtomic: string;
}

export type PlanStatus =
  | "draft"
  | "active"
  | "paused"
  | "triggered"
  | "completed"
  | "partial"
  | "failed"
  | "cancelled";

export interface Plan extends Condition {
  executionModel?: "vault";
  vaultGroupId?: string;
  /** Validated graph is authoritative; Condition fields support older readers only. */
  flow?: FlowGraph;
  actionEvaluations?: Record<string, EvaluationResult>;
  actionRunIds?: Record<string, string>;
  direction?: RuleDirection;
  entryBasketId?: string;
  entryBasketVersion?: number;
  budgetUsdc?: string;
  executionMode?: ExecutionMode;
  /** User configuration revision; market evaluations do not change it. Legacy plans start at zero. */
  revision?: number;
  id: string;
  name: string;
  basketId: string;
  basketVersion: number;
  sellBps: SaleBasisPoints;
  status: PlanStatus;
  createdAt: string;
  updatedAt: string;
  activatedAt?: string;
  allocations: PlanAllocation[];
  lastEvaluation?: EvaluationResult;
  runId?: string;
}

export interface ExecutionAttempt {
  receivedAtomic?: string;
  spentUsdcAtomic?: string;
  at: string;
  outcome:
    | "simulated"
    | "failed"
    | "skipped"
    | "submitted"
    | "outcome_unknown"
    | "confirmed";
  executionMode?: ExecutionMode;
  transactionSignature?: string;
  dataSource?: MarketMode;
  reason?: string;
  tokenPriceUsd?: string;
  usdcPriceUsd?: string;
  tokenObservedAt?: string;
  usdcObservedAt?: string;
  proceedsUsdcAtomic?: string;
}

export interface ExitItem {
  actionNodeId?: string;
  direction?: TradeDirection;
  id: string;
  assetId: string;
  inputAssetId?: string;
  receivedAtomic?: string;
  quantityAtomic: string;
  status:
    | "queued"
    | "simulating"
    | "simulated"
    | "failed"
    | "skipped"
    | "cancelled"
    | "awaiting_approval"
    | "submitted"
    | "outcome_unknown"
    | "confirmed";
  attempts: ExecutionAttempt[];
  proceedsUsdcAtomic?: string;
  error?: string;
  transactionSignature?: string;
  explorerUrl?: string;
  confirmedAt?: string;
  confirmedInputAtomic?: string;
  confirmedOutputAtomic?: string;
}

export interface ExitRun {
  actionNodeId?: string;
  direction?: RuleDirection;
  id: string;
  planId: string;
  dataSource?: MarketMode;
  executionMode?: ExecutionMode;
  walletAddress?: string;
  status:
    | "queued"
    | "processing"
    | "simulated"
    | "partial"
    | "failed"
    | "cancelled"
    | "awaiting_approval"
    | "submitted"
    | "outcome_unknown"
    | "confirmed";
  trigger: EvaluationResult;
  createdAt: string;
  updatedAt: string;
  items: ExitItem[];
}

export interface LiveQuote {
  direction?: TradeDirection;
  inputAssetId?: string;
  outputAssetId?: string;
  quoteId: string;
  transactionBase64: string;
  walletAddress: string;
  network: "solana:mainnet";
  inputMint: string;
  outputMint: string;
  inputAmount: string;
  outAmount: string;
  minOutAmount: string;
  slippageBps: number;
  priceImpactPct: string;
  feeBps: number;
  signatureFeeLamports: number;
  priorityFeeLamports: number;
  rentFeeLamports: number;
  simulatedNativeDebitLamports?: number;
  expiresAt: string;
}

export interface ActivityEvent {
  id: string;
  at: string;
  type: string;
  message: string;
  planId?: string;
  runId?: string;
}

export interface WorkerHeartbeat {
  lastSeenAt: string | null;
  lastEvaluatedAt: string | null;
  status: "starting" | "healthy" | "error";
  error?: string;
}

export interface AppState {
  ownerId: string;
  /** Avoid strategy catalog queries for accounts that have never created one. */
  hasAutomations?: boolean;
  walletAddress?: string;
  walletImport?: {
    id: string;
    address: string;
    status: "pending" | "ready" | "error";
    phase?: "verified" | "reading";
    startedAt?: string;
    error?: string;
  };
  assets: Asset[];
  prices: Prices;
  portfolio: Portfolio | null;
  baskets: Basket[];
  plans: Plan[];
  runs: ExitRun[];
  activity: ActivityEvent[];
  market: {
    mode: MarketMode;
    maxObservationAgeSeconds?: number;
    updatedAt: string | null;
    error?: string;
  };
  worker: WorkerHeartbeat;
}

export type PaperSaleResult =
  | {
      ok: true;
      proceedsUsdcAtomic: string;
      tokenPriceUsd: string;
      usdcPriceUsd: string;
      tokenObservedAt: string;
      usdcObservedAt: string;
    }
  | { ok: false; reason: string };

export type PaperPurchaseResult =
  | {
      ok: true;
      receivedAtomic: string;
      spentUsdcAtomic: string;
      tokenPriceUsd: string;
      usdcPriceUsd: string;
      tokenObservedAt: string;
      usdcObservedAt: string;
    }
  | { ok: false; reason: string };
