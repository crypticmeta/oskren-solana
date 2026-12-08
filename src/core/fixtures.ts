import { ASSETS } from "./registry";
import type { AppState, Prices } from "./types";

// Illustrative replay fixture values, never presented as live market quotes.
const REPLAY_USD: Record<string, string> = {
  bitcoin: "97000",
  solana: "180",
  "jupiter-exchange-solana": "0.82",
  bonk: "0.000024",
  dogwifcoin: "1.65",
  "usd-coin": "1",
};

export function createReplayPrices(nowMs = Date.now()): Prices {
  const at = new Date(nowMs).toISOString();
  return Object.fromEntries(
    ASSETS.map((asset) => [
      asset.id,
      {
        assetId: asset.id,
        priceUsd: REPLAY_USD[asset.id],
        observedAt: at,
        fetchedAt: at,
        source: "replay" as const,
      },
    ]),
  );
}

export function createDemoState(ownerId: string, nowMs = Date.now()): AppState {
  const at = new Date(nowMs).toISOString();
  return {
    ownerId,
    assets: ASSETS.map((asset) => ({ ...asset })),
    // Demo has sample holdings, but prices always come from the live provider.
    // An empty price set is an honest pending state, not a fictional quote.
    prices: {},
    portfolio: {
      id: `replay-${ownerId}`,
      snapshotAt: at,
      source: "replay",
      balances: {
        // Sample practice cash, never a deposit or a wallet balance.
        "usd-coin": "1000000000",
        "jupiter-exchange-solana": "2400000000",
        bonk: "8500000000000",
        dogwifcoin: "1250000000",
      },
      reserved: {},
      paperUsdcAtomic: "0",
    },
    baskets: [
      {
        id: "speculative",
        name: "Speculative",
        version: 1,
        assetIds: ["jupiter-exchange-solana", "bonk", "dogwifcoin"],
        createdAt: at,
      },
    ],
    plans: [],
    runs: [],
    activity: [],
    market: { mode: "live", updatedAt: null },
    worker: { status: "starting", lastSeenAt: null, lastEvaluatedAt: null },
  };
}

/** Explicit deterministic fixture; never the public Demo's initial market data. */
export function createReplayState(
  ownerId: string,
  nowMs = Date.now(),
): AppState {
  const state = createDemoState(ownerId, nowMs);
  state.prices = createReplayPrices(nowMs);
  state.market = { mode: "replay", updatedAt: new Date(nowMs).toISOString() };
  return state;
}
