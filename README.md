# Oskren

**Visual entry and exit rules for Solana.**

Set a market condition, choose what to buy or sell, and activate a funded plan. Oskren monitors and executes matching actions while the app is closed. The signal token can differ from the traded token.

[Open the app](https://app.oskren.space) · [Website](https://oskren.space) · [Source](https://github.com/crypticmeta/oskren-solana) · [Build updates](https://x.com/oskrendotspace)

> **Source status:** This revision enables public Live participation for any verified compatible wallet, includes a refundable execution reserve in activation, and removes Demo from the product, public API and worker. Deployment of this revision is pending verification. The existing Solana program is unchanged. **No funded Jupiter swap has been verified.** Earlier [deployment records](docs/verification/visual-vault-activation-2026-12-15.md) describe their named releases, not proof of this revision or a funded result.

## Create a plan

1. Connect your Solana wallet and verify ownership. Connecting alone grants no trading authority.
2. Open **Rules**. The default visual editor connects signals, price conditions, AND/OR/NOT and independent Buy/Sell actions. **Automations** offers a form for Buy once, Sell once or optional DCA.
3. Choose the token and amount. Buy uses existing USDC; Sell offers eligible positive available holdings. Both editors reuse the searchable token picker. Verify the full mint when identities are ambiguous.
4. Edits save automatically. **Test conditions** previews hypothetical outcomes without changing the saved condition or placing a trade.
5. Choose **Activate**. Review the trade allocation, the **0.001 SOL execution reserve**, and the funding transaction fees/account rent shown by your wallet. Approve funding once; several graph targets may require a batch of funding transactions.
6. Monitoring starts after the full funding batch, vault permissions and execution credit are verified. The persistent worker handles matching trades without another owner signature. Inspect results in **Plans** and **Activity**.

The execution reserve belongs to the logical plan: a graph shares one reserve across its child actions, while a standalone automation has its own. It is prepaid SOL credit held by the service, separate from the owner-controlled trading vault. Actual finalized network fees, including landed failed attempts, reduce that credit. A portion is protected so unused funds remain refundable; the full reserve is not available to spend on trades. Add SOL if the spendable balance runs low.

After the plan ends or is stopped and pending costs reconcile, **Refund unused SOL** reviews the net amount and refund network fee. The worker returns it to the original verified wallet. Unknown transaction outcomes remain reserved until evidence resolves them. See [execution budgets and refunds](docs/execution-budgets.md) for accounting, custody and recovery.

Each graph action follows its connected conditions and triggers once, independently. One branch can finish while another remains active. Actions are not an atomic bundle. Buy inputs must exist at activation; a Sell in the same graph cannot fund a Buy's initial allocation. DCA is optional, with an installment amount, interval and total budget.

Missing or stale observations block affected actions. Provider polling can miss brief market movements; routing, liquidity, slippage and network conditions can delay or prevent fills. Activation is not a guarantee of execution or price.

New participation has no wallet allowlist. Wallet verification, valid funding, permission checks, execution-credit limits and the operator's global execution switch still apply. The product exposes Live wallet plans only. Historical simulated data and old approval-based graph records are retained without converting them into permissions or executing simulated work.

Canonical wrapped SOL is labelled **SOL / Solana** in trade controls. Native SOL for fees and wrapped token balances remain distinct; the alias does not automatically wrap or unwrap funds.

## Drafts and saved graph plans

The visual editor keeps unfinished changes on the device and automatically syncs valid drafts after editing pauses. **Saving…**, **Saved**, **Saved on this device** and **Not synced** distinguish pending, acknowledged, local and failed persistence. Saving a draft never activates it or grants trading authority. **Activate** waits for the current draft to sync, then opens the review step.

Open **Plans** and choose **Edit** to return to a draft. Edits keep the saved plan's wallet execution identity. **Back to Plans** leaves the editor; it does not undo changes already saved automatically.

An active or paused historical graph plan can be edited only before an action starts. **Stop monitoring and edit** releases reservations and returns it to a draft. Editing does not restart monitoring; review and activate again when ready. Once a new Live graph has prepared vault allocations, its definition is fixed; use **Edit copy** to change the rule while preserving funding records and recovery controls.

Plans with execution history offer **Edit copy**, preserving the original plan and results. If another tab changes or starts a plan, editing cannot overwrite its newer state. Local changes remain in the browser; **Load latest** asks before replacing them with the saved version.

## Screenshots

These historical screenshots show earlier releases, including a retired simulated environment. They are retained as design and verification records, not representations of the current Live-only interface or funded trading. Displayed prices belong to their capture times.

![Oskren landing page with an illustrative signal connected to green Buy and red Sell actions](docs/screenshots/landing.jpg)

![Oskren visual editor connecting market signals and conditions to independent trade actions](docs/screenshots/rule-builder.jpg)

![Solana token search showing token identities and full mint addresses](docs/screenshots/token-search.jpg)

![Historical token picker from a retired simulated environment](docs/screenshots/automation-setup.jpg)

## Run locally

### Requirements

- Node.js **24 or newer** and npm.
- Docker with Docker Compose, or a PostgreSQL database you control.
- A CoinGecko API key with access to the endpoints used below. Onchain coverage depends on the account's API access.
- A Solana mainnet RPC endpoint for mint verification and wallet data. A Helius endpoint is supported but not required.

### 1. Install and configure

Clone the repository and install dependencies:

```bash
git clone https://github.com/crypticmeta/oskren-solana.git
cd oskren-solana
npm ci
cp .env.example .env
chmod 600 .env
```

Copy the example only for a fresh checkout; preserve an existing `.env`. Edit `.env` locally and supply:

| Variable                 | Configuration                                                                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`      | A new local database password.                                                                                                                                    |
| `DATABASE_URL`           | Use the same password in the example PostgreSQL connection URL. The Compose database is bound to `127.0.0.1:55438`. URL-encode special characters in credentials. |
| `SESSION_SECRET`         | A separate random secret, at least 32 characters for production.                                                                                                  |
| `COINGECKO_API_KEY`      | Your server-side API key. The example uses the Pro API base URL.                                                                                                  |
| `COINGECKO_API_BASE_URL` | Match your CoinGecko key and endpoint access. The supported hosts are `pro-api.coingecko.com` and `api.coingecko.com`.                                            |
| `SOLANA_RPC_URL`         | A full Solana mainnet RPC URL. The example uses the public Solana endpoint, which may be rate limited.                                                            |
| `HELIUS_API_KEY`         | Optional. A nonblank value builds a Helius mainnet URL and takes precedence over `SOLANA_RPC_URL`.                                                                |
| `JUPITER_API_KEY`        | Optional server-side Jupiter credential for the experimental Live implementation; verify provider access before testing it.                                       |
| `APP_URL`                | The exact browser origin. Keep `http://localhost:3000` for these instructions.                                                                                    |

Keep real credentials in `.env`, never in source, screenshots, shared rules or `NEXT_PUBLIC_*` variables. Web, migrations and worker must use the same database and configuration. Restart web and worker after changing environment variables.

### 2. Start PostgreSQL and the web app

```bash
docker compose up -d postgres
npm run db:migrate
npm run dev
```

Wait for PostgreSQL to become healthy before running migrations. Open **[http://localhost:3000](http://localhost:3000)**; using a different hostname from `APP_URL` can cause mutation-origin checks to reject requests.

### 3. Start the worker

In a second terminal, from the same repository:

```bash
npm run worker
```

The worker collects shared market observations, evaluates active plans and persistent strategies, dispatches authorised transactions and reconciles pending outcomes. Without it, the interface can load but strategies will not progress. The default provider poll interval is 60 seconds; evaluation continues between market refreshes. An existing live-data workspace and valid provider access are required; the browser can remain closed.

`MARKET_POLL_INTERVAL_SECONDS` and `MAX_OBSERVATION_AGE_SECONDS` are configurable in `.env.example`. The supported observation-age window is 10–120 seconds. Unavailable API access is shown as unavailable data; missing observations are never replaced by fictional prices.

## How CoinGecko API is used

CoinGecko data drives token discovery, condition evaluation and supported-holdings valuations:

- `/simple/price` supplies starter-asset USD prices and provider update times, including signals such as Bitcoin.
- Solana onchain token-price endpoints refresh registered and imported token mints, including prices and available market details.
- Onchain pool search and trending pools support name/symbol discovery. Token-info endpoints supply metadata and images when available. A full mint address can be checked through Solana RPC even when provider metadata is absent.
- The server and worker publish a shared PostgreSQL market snapshot rather than requesting every price again for each browser poll. Observations carry timestamps; absent or stale data cannot silently satisfy a condition.

The chooser prioritizes canonical identities, actual owned tokens and exact matches, then uses available liquidity for partial matches. Similar names do not establish identity: native SOL, Wrapped SOL and other contracts using SOL names remain distinct. API indexing, metadata, prices and executable liquidity are not guaranteed for every mint.

Market data is provided by [CoinGecko API](https://www.coingecko.com/en/api). Provider keys remain server-side.

## How Solana is used

- **Wallet Standard** discovers compatible wallets. An address-bound signed challenge authenticates ownership before balance import.
- **Mainnet RPC** reads native SOL and classic SPL/Token-2022 balances, verifies mint identity, decimals and token-program information, and supplies transaction evidence for the Live implementation.
- **Trading pairs** use mainnet USDC: Buy spends USDC; Sell receives USDC. Native SOL is retained for network fees. The canonical wrapped SOL mint is displayed as SOL while keeping native fee funds separate.
- **Historical wallet-approved graph execution** integrates Jupiter Swap V2 order/execute with per-swap signing, quote expiry, reservations, transaction-message binding and reconciliation. New Live graphs use the group funding barrier and delegated vault path; historical records are not automatically converted.
- **The deployed strategy vault** gives a separate worker delegate bounded authority over a per-strategy allocation. The program is [`TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk). [Finalized deployment evidence](docs/strategy-vault-mainnet-deployment-2026-12-15.md) records the bytecode, upgrade authority and costs. Funded Jupiter execution remains unverified; deployment verification of the public execution-budget revision is pending.

Oskren never requests the owner's seed phrase or wallet private key. Connecting a wallet grants no spending permission. Legacy graph swaps retain individual approval; new vault strategies require explicit owner authorisation of the allocated funds and policy. Only the worker receives the operator's separate delegated key. See the [vault trust boundaries and deployment requirements](docs/unattended-automation.md).

## Product analytics

The dedicated [Oskren Mixpanel project](https://mixpanel.com/project/4091912/view/4588823/app/home) records anonymous page views and selected product interactions. Production and development events are labelled separately so local testing can be excluded from traffic reports. Confirmed saves and activations are distinct from button clicks.

Do Not Track and Global Privacy Control are respected. Autocapture, session replay and IP enrichment are disabled. Events exclude wallet/account identifiers, balances, amounts, form contents, query strings and URL fragments. Only known campaign tags and bounded referrer hostnames are retained. Analytics failures do not interrupt editing or trading controls. See [analytics events and privacy boundaries](docs/analytics.md) for the implementation and verification limits. Project reports require authorized Mixpanel access.

## Architecture

One TypeScript codebase contains a Next.js application, a persistent Node.js worker and PostgreSQL storage.

```text
Browser / Wallet Standard
        │
Next.js UI and server API ─── CoinGecko / Solana RPC / Jupiter
        │
    PostgreSQL
        │
Persistent worker ────────── Market collection / evaluation / settlement
```

The API owns credential authorization, validation, wallet verification and command handling. PostgreSQL stores account-owned strategies, token identity, reservations, durable jobs, quote records and transaction attempts. The worker evaluates conditions, executes funded wallet vault trades and reconciles submitted transactions. Legacy visual graph wallet actions retain their approval flow.

```text
src/app/          Pages, layouts and API handlers
src/components/   Canvas, modal editors, wallet flow and workspace screens
src/client/       Wallet integration, sharing codec, draft state and formatting
src/core/         Flow validation, evaluation, assets and shared contracts
src/server/       Database, sessions, providers, commands and reconciliation
src/worker/       Market collection, graph/strategy evaluation and settlement
public/           Oskren branding and public assets
programs/         Solana strategy vault and isolated runtime checks
scripts/          Brand and social-image generation
tests/            Domain, database, wallet and provider-boundary tests
```

## Checks

Use a **local development database**, not a production database:

```bash
npx next typegen
npm run typecheck
npm test
npm run build
```

`next typegen` generates route types and `next-env.d.ts` for a fresh checkout before TypeScript runs.

Database tests create and drop isolated test schemas in the configured database. Those suites skip when `DATABASE_URL` is absent, so a passing run with skips is not the full database verification. Provider/RPC tests intercept external calls and use synthetic transaction fixtures; they do not spend funds or prove a real wallet swap.

Coverage includes independent graph actions, reservations, duplicate-execution prevention, stale observations, partial failure/retry, token identity, wallet lifecycle, sharing and Live quote/transaction boundaries. Browser testing and funded integration testing remain separate from this suite.

See the [verification summary](docs/verification/README.md), [Live execution contract](docs/live-execution.md) and [self-hosting guide](docs/deployment.md) for implementation details and remaining checks.

## Current limitations

- **Live mode has not been tested end to end with real funds.** Wallet-provider compatibility, physical mobile wallet handoff and funded settlement still need manual validation.
- Token-2022 and frozen wallet balances can be displayed but are not executable trade targets. NFTs, LP positions, staked assets and unreviewed token extensions are outside the MVP.
- Native SOL is the fee reserve; USDC is the funding/proceeds asset, rather than a selectable target for a USDC-to-itself swap.
- Visual graph actions are one-shot. Optional DCA and explicit budgeted repetition belong to Automations strategies; they are not graph nodes. Trailing stops and backtesting are not implemented. Graphs are bounded to 100 blocks and 200 connections.
- Imported balances are snapshots. Refresh them after external wallet changes.
- Accounts and strategies have no scheduled server-side expiry. Browser cookies have browser-imposed retention limits; clearing storage or revoking a credential can require signing in again. Verifying the same wallet recovers its bound account on another device. Conflicting legacy wallet bindings need explicit recovery.
- Off-chain conditions, quote freshness, percentage slippage and fee checks depend on the worker. The on-chain policy binds the approved pair and allocation, not the truth of an external market signal. Retained upgrade authority can replace the shared program.
- A timed-out Live submission can remain unresolved until its original signature is reconciled. It cannot be assumed to have failed or be safely replaced.

## Hackathon scope

Oskren's MVP was developed in December 2026 for the [Long Tail CoinGecko × Superteam hackathon](https://superteam.fun/earn/hackathon/long-tail), with implementation beginning on 5 December. The work built during this period includes the visual rule graph, separate Buy/Sell actions, Boolean conditions, CoinGecko-backed token discovery and observations, persistent account recovery, single-trade/DCA strategies, the unattended worker, owner-controlled vault program, and public deployment. The mainnet program deployment is verified; funded swap results are not claimed.

The intended track is [Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data). Submission material must describe the current Live flow accurately. Historical simulated recordings are not evidence of funded execution. No funded Live result is claimed. A submission video is not yet linked here.

Existing Oskren branding is included in `public/brand/oskren/`. Third-party component notices are recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
