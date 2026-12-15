import { describe, it, expect } from "vitest";
import { availableTradeBalances } from "../src/client/trade-balances";
import { ASSETS } from "../src/core/registry";
import type { AppState } from "../src/core/types";
function state() {
  return {
    assets: [...ASSETS],
    portfolio: {
      source: "replay",
      balances: {
        bonk: "9007199254740993123",
        "jupiter-exchange-solana": "0",
        "usd-coin": "1000000000",
      },
      reserved: { bonk: "9007199254740993122" },
      tokenRestrictions: {},
    },
  } as unknown as AppState;
}
describe("mode-specific available sell balances", () => {
  it("keeps a single available atomic unit beyond Number precision and excludes zero/funding tokens", () => {
    expect(availableTradeBalances(state(), "paper")).toEqual({ bonk: "1" });
  });
  it("excludes fully reserved, restricted and malformed balances", () => {
    const s = state();
    s.portfolio!.tokenRestrictions = { bonk: "Frozen" };
    expect(availableTradeBalances(s, "paper")).toEqual({});
    s.portfolio!.tokenRestrictions = {};
    s.portfolio!.reserved.bonk = s.portfolio!.balances.bonk;
    expect(availableTradeBalances(s, "paper")).toEqual({});
    s.portfolio!.balances.bonk = "1e30";
    expect(availableTradeBalances(s, "paper")).toEqual({});
  });
  it("never substitutes Demo balances for a verified Live wallet snapshot", () => {
    const s = state();
    expect(availableTradeBalances(s, "wallet")).toEqual({});
    s.walletAddress = "owner";
    s.walletImport = {
      status: "ready",
      address: "owner",
    } as AppState["walletImport"];
    s.portfolio!.source = "wallet";
    s.portfolio!.walletAddress = "owner";
    expect(availableTradeBalances(s, "wallet")).toEqual({ bonk: "1" });
    s.portfolio!.paperModified = true;
    expect(availableTradeBalances(s, "wallet")).toEqual({});
    s.portfolio!.paperModified = false;
    s.portfolio!.walletAddress = "different";
    expect(availableTradeBalances(s, "wallet")).toEqual({});
  });
});
