import { withSession } from "@/server/http";
import { searchTokens } from "@/server/token-search";
import { readState } from "@/server/session";
export const runtime = "nodejs";
export async function GET(request: Request) {
  const query = new URL(request.url).searchParams;
  return withSession(request, async (session) => {
    const state = await readState(session.id);
    const portfolio = state.portfolio;
    const actual =
      portfolio?.source === "wallet" &&
      state.walletAddress === portfolio.walletAddress &&
      !!state.walletAddress &&
      !portfolio.paperModified &&
      portfolio.paperUsdcAtomic === "0" &&
      (!state.walletImport ||
        (state.walletImport.status === "ready" &&
          state.walletImport.address === state.walletAddress));
    return searchTokens(
      {
        q: query.get("q") ?? undefined,
        purpose: query.get("purpose") ?? undefined,
        page: query.get("page") ?? undefined,
      },
      actual
        ? {
            ownedAssets: state.assets,
            knownAssets: state.assets,
            balances: portfolio.balances,
            prices: state.prices,
            tokenRestrictions: portfolio.tokenRestrictions,
          }
        : { knownAssets: state.assets, prices: state.prices },
    );
  });
}
