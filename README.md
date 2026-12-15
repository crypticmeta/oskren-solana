# Oskren

**Visual entry and exit rules for Solana.**

Build a flow that watches a market signal, checks your conditions, and buys or sells selected Solana tokens. The token you watch can be different from the token you trade: a Bitcoin price condition can trigger a USDC-funded purchase of a Solana token, a sale of existing holdings, or separate Buy and Sell actions.

[Open the app](https://app.oskren.space) · [Website](https://oskren.space) · [Source](https://github.com/crypticmeta/oskren-solana) · [Build updates](https://x.com/oskrendotspace)

> **Implementation status:** The new Live visual-graph vault bridge is implemented locally; its deployment is pending. It lets an owner approve the initial allocation, then close the app while the worker monitors and executes matching actions. **No funded Jupiter swap has been verified.** Earlier app, worker, mainnet program and unattended Demo evidence is recorded in the [deployment and verification record](docs/production-release-2026-12-15.md); that record does not verify this local change. Start with Demo.

The visual editor is the default rule-building surface. It connects independent signals, conditions and Buy/Sell actions. The optional Automations editor walks through **Trade → Trigger → Review** for persistent single trades or DCA. Lifecycle controls and execution overrides are optional. Live vault strategies require an explicitly authorised allocation; connecting a wallet grants no spending permission. Read [unattended automation](docs/unattended-automation.md) for operation and recovery.

## What you can build

- Open **Rules** to use the visual editor. Add Signal, price Condition, AND, OR, NOT, Buy and Sell blocks, then open a block to edit its settings.
- Switch to **Automations** for a single Buy, a single Sell, or optional DCA, with independent start, pause/resume, stop and exit conditions.
- Combine conditions and connect each action to its own trigger. Several actions can share a condition; each action runs once, independently.
- Search Solana tokens by name, symbol or full mint address, with logos, current indicative prices and copyable addresses where available.
- Start with sample holdings, or connect a compatible Solana wallet to read supported balances. Demo trades update a separate simulated ledger.
- Save and activate plans, follow their status, inspect per-token outcomes, and retry eligible failed items without repeating successful ones.
- Share rule settings through a link or export a branded PNG. Shared settings do not include wallet addresses, balances or spending authority.
- Use the canvas on desktop or mobile, with light/dark themes and mobile bottom navigation.

### Execution paths

| Path                 | Behaviour                                                                                                                                       | Current verification                                                                         |
| -------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------- |
| Visual editor · Demo | The worker evaluates connected conditions and records simulated one-shot Buy/Sell outcomes.                                                     | Demo save, activation, results and persistence have been exercised.                          |
| Automations · Demo   | The worker runs single trades or optional DCA with lifecycle conditions and a lifetime budget.                                                  | An unattended buy-once strategy completed exactly one simulated execution without a browser. |
| Visual editor · Live | New graphs use an owner-approved vault funding batch; the worker starts after every allocation confirms, then executes matching actions without per-trade approval. | Local implementation; bridge deployment and funded settlement remain unverified. |
| Automations · Live   | The owner signs an immutable vault policy and funds its allocation; a separate worker delegate requests bounded swaps without per-swap prompts. | Mainnet deployment checked; private pilot configured, funded execution still unverified.     |

All paths use CoinGecko observations. Missing or stale data blocks affected evaluations. The worker never receives the owner's wallet key. Historical wallet-approved graph plans retain their execution mode, approval requirements and history; switching editors does not convert them into vault strategies.

## Try the Demo

1. Open [app.oskren.space](https://app.oskren.space), keep **Demo** selected, and wait for market prices to load. No wallet is required to use sample holdings.
2. Open **Rules**; the visual editor opens by default. Connect a Signal to a price Condition, then connect the condition to a Buy or Sell block. Add AND, OR or NOT to manage multiple conditions. Switch to **Automations** for persistent single trades and optional DCA.
3. Open each block to choose its token, threshold and amount. A new price condition starts from its signal's current fresh price. Buy uses a USDC budget; Sell uses a percentage of selected holdings.
4. Edits are kept automatically; the status beside **Activate** shows whether the draft has synced. Choose **Test conditions** to inspect the current evaluation without placing a trade.
5. Choose **Activate**, review the Demo allocation and conditions, then confirm activation. A condition that is already satisfied can trigger on the next evaluation.
6. Check **Activity** for simulated outcomes. Refresh to confirm that the plan, balances and history persist.

Each action follows only its connected conditions and triggers once. One branch can finish while another remains active. Actions are separate trades, not an atomic bundle. Buy inputs must be funded with existing USDC at activation; proceeds from a sale in the same flow do not fund a Buy reservation.

Demo fills use observed token/USD and USDC/USD prices, rounded to token atomic units. They **exclude routing, liquidity constraints, fees, slippage, price impact and network costs**. They are not executable quotes or predictions of real trading performance. Missing or stale prices block the affected evaluation or fill rather than being replaced with invented prices.

For a persistent Demo instead, open [Rules → Automations](https://app.oskren.space/rules?surface=actions). In **Trade**, choose Buy once, Sell once or DCA and enter the token and amount. In **Trigger**, choose whether to start after activation or wait for conditions. **Review** shows the exact allocation, trigger and limits before activation. A name is optional. Back and Edit preserve your entries; valid changes save automatically. Inspect saved strategies and outcomes in Plans and Activity. The worker continues while the browser is closed. DCA is optional and adds an installment size, interval and budget.

Both editors use the same searchable token modal. **Buy** searches by name, symbol or full mint; newly discovered tokens are registered and validated on the server before selection. **Sell**, including DCA Sell, shows only eligible holdings with a positive available balance and displays the available amount. Reservations reduce that amount. Demo uses its simulated portfolio; Live requires the matching wallet snapshot. Frozen or otherwise restricted assets stay unavailable.

For a Live automation, **Activate** opens one allocation and fee review. Approving its wallet transaction creates and funds the strategy vault. The server waits for confirmation, checks the current allocation and policy allowance, then starts monitoring automatically. There is no second Activate step. The activation request survives browser closure after submission; an unsigned review or unconfirmed transaction is never shown as monitoring. Cancelling activation stops the continuation, while already submitted funding still reconciles and remains recoverable.

The local Live visual-graph implementation uses the same worker and vault execution path. **Activate** freezes each Buy/Sell allocation and opens a funding review. Multiple action targets may require several isolated vaults and funding transactions in one wallet approval batch. The server durably stages the complete signed batch before broadcast and starts monitoring only after every member's funding and policy checks pass. Graph conditions retain their exact Boolean and stale-data behaviour. Actions execute independently, not as an atomic bundle; funds for each action must exist at activation.

Graph activation first checks the operator executor's separate fee reserve (at least 0.01 SOL). Owners still need SOL for funding transaction fees and account rent. Partial or uncertain funding stays recoverable: retry reconciles submitted signatures and prepares only remaining allocations, without requesting a duplicate deposit. Stop, withdrawal and revocation remain explicit controls. No open browser or per-trade approval is needed after successful activation, but observed triggers, routing and fills are not guaranteed. Deployment of this bridge and a real funded test are pending.

Plans, Activity and the automation overview follow the selected **Demo** or **Live** mode. Strategies retain their immutable execution mode; database queries scope their records and related history to that mode. Each compact plan row exposes its next action, with settings and fund management inside Details.

The canonical wrapped-SOL mint is labelled **SOL / Solana** in trade controls. Identity and balances remain exact: native SOL for fees is separate from wrapped trading balances. The current funding and withdrawal transactions use wrapped-token accounts; the display alias does not automatically wrap or unwrap native SOL.

[Demo holdings-only token picker](docs/screenshots/automation-setup.jpg) · [Shared picker and release verification](docs/verification/shared-token-picker-2026-12-15.md)

The [closed-tab Demo receipt](docs/verification/short-demo-closed-tab-2026-12-15.json) records one simulated 10 USDC purchase of 9.393985 RAY, confirmed after the app tab closed and before it reopened. It verifies the persistent worker's Demo path; it does not establish funded settlement.

## Drafts and saved graph plans

The visual editor keeps unfinished changes on the device and automatically syncs valid drafts after editing pauses. **Saving…**, **Saved**, **Saved on this device** and **Not synced** distinguish pending, acknowledged, local and failed persistence. Saving a draft never activates it or grants trading authority. **Activate** waits for the current draft to sync, then opens the review step.

Open **Plans** and choose **Edit** to return to a draft. Edits keep that plan's Demo or Live mode. **Back to Plans** leaves the editor; it does not undo changes already saved automatically.

An active or paused historical graph plan can be edited only before an action starts. **Stop monitoring and edit** releases reservations and returns it to a draft. Editing does not restart monitoring; review and activate again when ready. Once a new Live graph has prepared vault allocations, its definition is fixed; use **Edit copy** to change the rule while preserving funding records and recovery controls.

Plans with execution history offer **Edit copy**, preserving the original plan and results. If another tab changes or starts a plan, editing cannot overwrite its newer state. Local changes remain in the browser; **Load latest** asks before replacing them with the saved version.

## Screenshots

The first three images were captured from the public site on 15 December 2026. The fourth uses an isolated local Demo environment running the exact deployed image from source `5694552ca66cf6da0e097c2966fadcfb38bbfb89`; its RAY 9.393985 holding follows a simulated purchase. Workspace screenshots show Demo mode; displayed observations belong to the capture, not a current executable quote.

![Oskren landing page with an illustrative signal connected to green Buy and red Sell actions](docs/screenshots/landing.jpg)

![Oskren visual editor connecting market signals and conditions to independent trade actions](docs/screenshots/rule-builder.jpg)

![Solana token search showing token identities and full mint addresses](docs/screenshots/token-search.jpg)

![Demo Sell token picker showing positive available holdings, including 9.393985 RAY from a simulated purchase](docs/screenshots/automation-setup.jpg)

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
- **Trading pairs** use mainnet USDC: Buy spends USDC; Sell receives USDC. Native SOL is retained for network fees. The canonical wrapped SOL mint is displayed as SOL while keeping native fee funds separate.
- **Historical wallet-approved graph execution** integrates Jupiter Swap V2 order/execute with per-swap signing, quote expiry, reservations, transaction-message binding and reconciliation. New Live graphs use the locally implemented group funding barrier and delegated vault path; historical records are not automatically converted.
- **The deployed strategy vault** gives a separate worker delegate bounded authority over a per-strategy allocation. The program is [`TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk). [Finalized deployment evidence](docs/strategy-vault-mainnet-deployment-2026-12-15.md) records the bytecode, upgrade authority and costs. Funded Jupiter execution remains unverified; public Live automation is disabled.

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

The API owns credential authorization, validation, wallet verification and command handling. PostgreSQL stores account-owned strategies, token identity, reservations, durable jobs, quote records and transaction attempts. The worker evaluates conditions, processes Demo fills, executes authorised vault trades and reconciles submitted transactions. Legacy visual graph wallet actions retain their approval flow.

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
- Imported balances are snapshots. External wallet changes require another import, and Demo balances evolve independently of the real wallet.
- Accounts and strategies have no scheduled server-side expiry. Browser cookies have browser-imposed retention limits; clearing storage or revoking a credential can require signing in again. Verifying the same wallet recovers its bound account on another device. Conflicting legacy wallet bindings need explicit recovery.
- Off-chain conditions, quote freshness, percentage slippage and fee checks depend on the worker. The on-chain policy binds the approved pair and allocation, not the truth of an external market signal. Retained upgrade authority can replace the shared program.
- A timed-out Live submission can remain unresolved until its original signature is reconciled. It cannot be assumed to have failed or be safely replaced.

## Hackathon scope

Oskren's MVP was developed in December 2026 for the [Long Tail CoinGecko × Superteam hackathon](https://superteam.fun/earn/hackathon/long-tail), with implementation beginning on 5 December. The work built during this period includes the visual rule graph, separate Buy/Sell actions, Boolean conditions, CoinGecko-backed token discovery and observations, persistent account recovery, single-trade/DCA strategies, the unattended worker, owner-controlled vault program, and public deployment. The mainnet program deployment is verified; funded swap results are not claimed.

The intended track is [Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data). The submission should demonstrate the working Demo and clearly label simulation. No funded Live result is claimed. A submission video is not yet linked here.

Existing Oskren branding is included in `public/brand/oskren/`. Third-party component notices are recorded in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
