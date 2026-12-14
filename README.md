# Oskren

**Visual entry and exit rules for Solana.**

Build a flow that watches a market signal, checks your conditions, and buys or sells selected Solana tokens. The token you watch can be different from the token you trade: a Bitcoin price condition can trigger a USDC-funded purchase of a Solana token, a sale of existing holdings, or separate Buy and Sell actions.

[Open the app](https://app.oskren.space) · [Website](https://oskren.space) · [Source](https://github.com/crypticmeta/oskren-solana) · [Build updates](https://x.com/oskrendotspace)

> **MVP status:** Demo uses real CoinGecko market data and simulated execution. Live mode is implemented, but **has not been tested end to end with a funded wallet**. Automated provider/RPC tests, a deployed website, and working market data do not establish that real swaps work. Start with Demo.

The implementation includes persistent account-owned strategies, single Buy/Sell actions, optional DCA, lifecycle conditions, a durable scheduler and an owner-controlled Solana vault program. The program is a separate on-chain deployment; Live vault execution requires operator configuration and explicit owner authorisation. Read [unattended automation](docs/unattended-automation.md) for operation, recovery and release requirements.

## What you can build

- Choose a single Buy, a single Sell, or optional DCA under Rules → Actions, with independent start, pause/resume, stop and exit conditions.
- Drag Signal, price Condition, AND, OR, NOT, Buy and Sell blocks onto a canvas. Open a block to edit its settings in a modal.
- Combine conditions and connect each action to its own trigger. Several actions can share a condition; each action runs once, independently.
- Search Solana tokens by name, symbol or full mint address, with logos, current indicative prices and copyable addresses where available.
- Start with sample holdings, or connect a compatible Solana wallet to read supported balances. Demo trades update a separate simulated ledger.
- Save and activate plans, follow their status, inspect per-token outcomes, and retry eligible failed items without repeating successful ones.
- Share rule settings through a link or export a branded PNG. Shared settings do not include wallet addresses, balances or spending authority.
- Use the canvas on desktop or mobile, with light/dark themes and mobile bottom navigation.

### Demo and Live

|                          | Demo                                                                     | Live — not yet tested with funds                                                                     |
| ------------------------ | ------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- |
| Market data              | Real CoinGecko observations                                              | Real CoinGecko observations                                                                          |
| Holdings                 | Sample holdings or an imported wallet snapshot                           | Fresh, verified wallet balances                                                                      |
| When a condition matches | Simulates the corresponding action                                       | Creates an action waiting for wallet approval                                                        |
| Execution                | Updates the simulated ledger; no wallet transaction                      | Intended to request a Jupiter quote, obtain explicit wallet approval, submit and reconcile each swap |
| Verification             | Automated tests and browser checks; simulated trades have been exercised | Provider/RPC fixtures only; real wallet approval and funded settlement remain unverified             |

The table describes the legacy visual graph flow. The new Actions editor supports owner-authorised vault strategies without per-swap wallet prompts when live automation is configured. The worker uses an operator-owned delegated key; it never receives the owner's wallet key. Wallet login proves ownership without granting spending permission. Existing plans retain their original execution mode and approval requirements.

## Try the Demo

1. Open [app.oskren.space](https://app.oskren.space), keep **Demo** selected, and wait for market prices to load. No wallet is required to use sample holdings.
2. Open **Rules → Visual graph**. Connect a Signal to a price Condition, then connect the condition to a Buy or Sell block. Add AND, OR or NOT to manage multiple conditions. The **Actions** editor is the alternative for persistent single trades and optional DCA.
3. Open each block to choose its token, threshold and amount. A new price condition starts from its signal's current fresh price. Buy uses a USDC budget; Sell uses a percentage of selected holdings.
4. Save the Demo draft, review it in **Plans**, then activate it. A condition that is already satisfied can trigger on the next evaluation.
5. Check **Activity** for simulated outcomes. Refresh to confirm that the plan, balances and history persist.

Each action follows only its connected conditions and triggers once. One branch can finish while another remains active. Actions are separate trades, not an atomic bundle. Buy inputs must be funded with existing USDC at activation; proceeds from a sale in the same flow do not fund a Buy reservation.

Demo fills use observed token/USD and USDC/USD prices, rounded to token atomic units. They **exclude routing, liquidity constraints, fees, slippage, price impact and network costs**. They are not executable quotes or predictions of real trading performance. Missing or stale prices block the affected evaluation or fill rather than being replaced with invented prices.

## Edit a saved plan

Open **Plans** and choose **Edit** to change a draft in the canvas. **Save changes** updates that plan; **Cancel** leaves its saved settings unchanged. Its original Demo or Live mode is preserved.

An active or paused plan can be edited only before any action has started. Confirm **Stop monitoring and edit** to release its reservations and return it to a draft. Saving or cancelling does not restart monitoring; activate the draft separately when ready.

Plans with execution history offer **Edit copy**, which creates a new draft and preserves the original plan and results. If another tab changes a plan while you edit, saving is blocked and your unsaved canvas stays in this browser. **Load latest** asks before replacing those edits with the saved version.

## Screenshots

Public UI captured on 8 December 2026. The workspace screenshots show Demo mode with sample holdings and simulated execution; displayed prices are observations from that capture, not current quotes.

![Oskren landing page with an illustrative signal connected to green Buy and red Sell actions](docs/screenshots/landing.jpg)

![Demo rule canvas connecting a Bitcoin signal through a price condition to a Sell action for sample holdings](docs/screenshots/rule-builder.jpg)

![Solana token search distinguishing native SOL, Wrapped SOL and other tokens by their full mint addresses](docs/screenshots/token-search.jpg)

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

`MARKET_POLL_INTERVAL_SECONDS` and `MAX_OBSERVATION_AGE_SECONDS` are configurable in `.env.example`. The supported observation-age window is 10–120 seconds. Unavailable API access is shown as unavailable data; Demo does not fall back to fictional market prices.

## How CoinGecko API is used

CoinGecko data drives token discovery, condition evaluation and Demo valuations:

- `/simple/price` supplies starter-asset USD prices and provider update times, including signals such as Bitcoin.
- Solana onchain token-price endpoints refresh registered and imported token mints, including prices and available market details.
- Onchain pool search and trending pools support name/symbol discovery. Token-info endpoints supply metadata and images when available. A full mint address can be checked through Solana RPC even when provider metadata is absent.
- The server and worker publish a shared PostgreSQL market snapshot rather than requesting every price again for each browser poll. Observations carry timestamps; absent or stale data cannot silently satisfy a condition.

The chooser prioritizes canonical identities, actual owned tokens and exact matches, then uses available liquidity for partial matches. Similar names do not establish identity: native SOL, Wrapped SOL and other contracts using SOL names remain distinct. API indexing, metadata, prices and executable liquidity are not guaranteed for every mint.

Market data is provided by [CoinGecko API](https://www.coingecko.com/en/api). Provider keys remain server-side.

## How Solana is used

- **Wallet Standard** discovers compatible wallets. An address-bound signed challenge authenticates ownership before balance import.
- **Mainnet RPC** reads native SOL and classic SPL/Token-2022 balances, verifies mint identity, decimals and token-program information, and supplies transaction evidence for the Live implementation.
- **Trading pairs** use mainnet USDC: Buy spends USDC; Sell receives USDC. Native SOL is retained for network fees. Wrapped SOL has its own mint and is labeled WSOL.
- **Experimental Live execution** integrates Jupiter Swap V2 order/execute with wallet signing, quote expiry, input reservations, transaction-message binding and chain reconciliation. These controls have automated fixture coverage; a funded end-to-end swap is still untested.

Oskren never requests the owner's seed phrase or wallet private key. Connecting a wallet grants no spending permission. Legacy graph swaps retain individual approval; new vault strategies require explicit owner authorisation of the allocated funds and policy. Only the worker receives the operator's separate delegated key. See the [vault trust boundaries and deployment requirements](docs/unattended-automation.md).

## Architecture

One TypeScript codebase contains a Next.js application, a persistent Node.js worker and PostgreSQL storage.

```text
Browser / Wallet Standard
        │
Next.js UI and server API ─── CoinGecko / Solana RPC / Jupiter
        │
    PostgreSQL
        │
Persistent worker ────────── CoinGecko market collection
```

The API owns credential authorization, validation, wallet verification and command handling. PostgreSQL stores account-owned strategies, token identity, reservations, durable jobs, quote records and transaction attempts. The worker evaluates conditions, processes Demo fills, executes authorised vault trades and reconciles submitted transactions. Legacy visual graph wallet actions retain their approval flow.

```text
src/app/          Pages, layouts and API handlers
src/components/   Canvas, modal editors, wallet flow and workspace screens
src/client/       Wallet integration, sharing codec, draft state and formatting
src/core/         Flow validation, evaluation, assets and shared contracts
src/server/       Database, sessions, providers, commands and reconciliation
src/worker/       Market collection, plan evaluation and simulated execution
public/           Oskren branding and public assets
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
- Rules are one-shot. Recurring execution, trailing stops, backtesting and unattended signing are not implemented. Graphs are bounded to 100 blocks and 200 connections.
- Imported balances are snapshots. External wallet changes require another import, and Demo balances evolve independently of the real wallet.
- Workspaces use browser sessions. Verifying the same wallet in another browser does not restore the original workspace; there is no cross-device account recovery.
- A timed-out Live submission can remain unresolved until its original signature is reconciled. It cannot be assumed to have failed or be safely replaced.

## Hackathon scope

Oskren's MVP was developed in December 2026 for the [Long Tail CoinGecko × Superteam hackathon](https://superteam.fun/earn/hackathon/long-tail), with implementation beginning on 5 December. The build includes the visual rule graph, separate Buy/Sell actions, Boolean condition management, real CoinGecko data, API-backed Solana token discovery, simulated execution, wallet-flow implementation, persistence and public deployment.

The intended track is [Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data). The submission should demonstrate the working Demo and clearly label simulation. No funded Live result is claimed. A submission video is not yet linked here.

Existing Oskren branding is included in `public/brand/oskren/`. Third-party component notices are recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
