# Oskren

**Set the rule. Let it run.**

Oskren turns market conditions into funded Solana trades. Watch one token, trade another: **when SOL reaches $50, buy 10 USDC of CARS**. Use the visual graph or a step-by-step form, approve the allocation, and let a persistent worker monitor the market and execute matching actions.

[App](https://app.oskren.space) · [Website](https://oskren.space) · [Source](https://github.com/crypticmeta/oskren-solana) · [Build updates](https://x.com/oskrendotspace)

**Verified mainnet result:** a localhost application and persistent worker completed a real **10 USDC → 61.029093 CARS** purchase. The transaction finalized successfully with a **0.000005 SOL execution fee**. [View the transaction](https://explorer.solana.com/tx/2xacTrj2S9H1kLUA7frgoHJbFceRXYnLiR6gAP83ig2MyL9a7BpetyAbKvivGGGfSitLMEJW6buME8SDpgCdmWp7) · [Read the test and its limits](docs/verification/local-mainnet-cars-2026-12-16.md).

The app and persistent worker are deployed from `da8743c80e103e379ff13e008869b0f64aa247a8`. Both public domains serve the verified release and database/worker health checks pass. The funded test proves the recorded mainnet Buy; production-origin funding, real refunds and broader wallet compatibility remain separate acceptance checks. [Hosted release](docs/verification/hosted-release-2026-12-16.md) · [Verification status](docs/verification/README.md).

[Watch the 36-second product demo](https://x.com/oskrendotspace/status/2132916812182642816). The video shows the actual CARS result and finalized transaction.

## How it works

1. **Build a rule.** The default visual editor connects signals, price conditions, Boolean logic and independent Buy/Sell actions. The Automations form supports Buy once, Sell once and optional DCA.
2. **Choose the trade.** Search tokens by name or mint. Buy spends existing USDC; Sell lists eligible holdings with positive available balances. The signal token can differ from the trade token.
3. **Review and approve.** Activation includes the trading allocation and a default **0.001 SOL refundable execution reserve** per logical plan. Your wallet shows initial network fees and account rent. Multiple graph allocations can require a batch of funding transactions.
4. **Leave monitoring to the worker.** Monitoring starts only after the complete funding batch, vault policy and execution credit confirm. Matching trades then execute without another owner signature. Plans and Activity show progress and transaction evidence.

Changes autosave. Preparing an **unsigned** activation review leaves the graph an editable Draft. Closing or declining that review does not activate it. The exact plan revision and allocation become bound when the complete signed funding batch is durably accepted; submitted or uncertain transactions remain recoverable rather than being discarded. Plans with committed funding or execution history offer **Edit copy**.

Each graph action is independent and one-shot; graph actions are not an atomic bundle. DCA belongs to the Automations form and has an installment size, interval and total budget. A Sell in a graph cannot supply another action's initial Buy allocation.

### Funds and execution costs

Trade allocations live in owner-controlled strategy vaults. A graph shares one execution reserve across its child actions. The reserve is **service-held SOL credit**, separate from the trading vault; actual finalized network fees, including landed failed attempts, reduce it. Part is protected to preserve refund capacity.

After a plan ends or is stopped and pending costs reconcile, **Refund unused SOL** reviews the amount returned to the original verified owner, less its network fee. Unknown outcomes stay reserved until resolved. Refund accounting has fixture coverage; a real refund has **not** been verified. See [execution budgets and custody](docs/execution-budgets.md).

Accounts and strategies have no scheduled server-side expiry. Browser storage removal, credential revocation or browser retention limits can require signing in again. Re-verifying the same wallet recovers its bound account.

## Current interface

These are localhost captures of the current interface using real mainnet data. The graph and activation review show an unactivated copy of the tested rule; Activity and reserve details show its actual completed result. Prices belong to capture time.

| Visual rule                                                                                  | Compact activation                                                                                      |
| -------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| ![SOL price condition connected to a 10 USDC CARS buy](docs/screenshots/current-graph.jpg)   | ![Activation review with one approval and a 0.001 SOL reserve](docs/screenshots/current-activation.jpg) |
| Confirmed activity                                                                           | Remaining execution reserve                                                                             |
| ![Actual CARS buy confirmation and funding lifecycle](docs/screenshots/current-activity.jpg) | ![0.000995 SOL remaining after a 0.000005 SOL execution fee](docs/screenshots/current-reserve.jpg)      |

## Run locally

Use Node.js **24+**, npm and PostgreSQL. Docker Compose can provide the local database. You also need server-side CoinGecko access and a Solana mainnet RPC endpoint; funded execution requires Jupiter access and a separately configured worker delegate.

```bash
git clone https://github.com/crypticmeta/oskren-solana.git
cd oskren-solana
npm ci
cp .env.example .env
chmod 600 .env
```

Copy the example only for a fresh checkout. Preserve an existing `.env` and edit credentials locally:

| Variable                                      | Purpose                                                                                                                                  |
| --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `POSTGRES_PASSWORD`, `DATABASE_URL`           | Matching local database credentials; Compose binds PostgreSQL to `127.0.0.1:55438`. URL-encode special characters in the connection URL. |
| `SESSION_SECRET`                              | Independent random secret; use at least 32 characters in production.                                                                     |
| `APP_URL`                                     | Exact browser origin, such as `http://localhost:3000`; hostname and port must match.                                                     |
| `COINGECKO_API_KEY`, `COINGECKO_API_BASE_URL` | Provider key and matching API base/access tier.                                                                                          |
| `SOLANA_RPC_URL`                              | Mainnet RPC URL. A nonblank optional `HELIUS_API_KEY` takes precedence.                                                                  |
| `JUPITER_API_KEY`                             | Routing credential where required by provider access.                                                                                    |

Keep credentials out of Git, screenshots and `NEXT_PUBLIC_*` variables. Web, migrations and worker must use the same database and compatible configuration.

```bash
docker compose up -d postgres
# Wait for PostgreSQL to become healthy.
npm run db:migrate
npm run dev
```

Open [localhost:3000](http://localhost:3000). In a second terminal:

```bash
npm run worker
```

The worker collects market observations, evaluates conditions, dispatches authorised transactions and reconciles settlement. It must stay running independently of the browser. Without it, pages can load while strategies make no progress. The default market refresh interval is 60 seconds; evaluation continues between refreshes. `MARKET_POLL_INTERVAL_SECONDS` and `MAX_OBSERVATION_AGE_SECONDS` configure polling and freshness.

`AUTOMATION_ENABLED=false` is the safe setup default. Before enabling real execution, configure the deployed `AUTOMATION_VAULT_PROGRAM_ID` and public `AUTOMATION_EXECUTOR_ADDRESS` for web and worker. Supply the protected `AUTOMATION_EXECUTOR_KEYPAIR_FILE` **to the worker only**. Never use a customer's private key or expose the signing file to web. Owner-approved activation supplies plan execution credit. Follow [self-hosting](docs/deployment.md), [vault boundaries](docs/unattended-automation.md) and [execution-budget requirements](docs/execution-budgets.md) before enabling it.

## CoinGecko and Solana

**CoinGecko** supplies token discovery, condition observations and supported-holdings valuations. `/simple/price` covers starter assets; Solana onchain token-price endpoints refresh registered mints. Onchain pool search, trending pools and token metadata support discovery. API coverage depends on the provider account and indexed token. The server and worker share a timestamped PostgreSQL market snapshot; missing or stale observations never silently satisfy a condition.

**Solana** provides Wallet Standard ownership authentication, balance/mint reads, funded vault authority and transaction evidence. Buy spends mainnet USDC and Sell receives USDC. Canonical wrapped SOL is labelled **SOL** in trade controls, while native fee SOL remains separate; the label does not wrap or unwrap funds automatically. Token names are not identities: verify the full mint when ambiguous.

The deployed [strategy-vault program](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk) limits the delegate to the approved pair and allocation. CoinGecko signal truth, freshness, routing and slippage checks remain off-chain. Upgrade authority is retained. Oskren never requests the owner's seed phrase or private key. [Program deployment record](docs/strategy-vault-mainnet-deployment-2026-12-15.md).

Market data: [CoinGecko API](https://www.coingecko.com/en/api).

## Architecture and checks

```text
Browser + owner wallet
        │
Next.js UI / API ───── CoinGecko · Solana RPC · Jupiter
        │
    PostgreSQL
        │
Persistent worker ─── condition evaluation · signed outbox · settlement
```

`src/core` contains graph/domain contracts, `src/server` owns authorization and persistence, `src/client` integrates wallets, `src/worker` runs background evaluation, and `programs` contains the strategy vault. PostgreSQL stores durable accounts, plan revisions, funding requests, execution intents and fee reservations.

With a **local test database**, run:

```bash
npx next typegen
npm run typecheck
npm test
npm run build
```

Database suites create and remove isolated schemas. They skip without `DATABASE_URL`; a run with skips is not full database verification. Provider fixtures do not prove mainnet execution. The [verification index](docs/verification/README.md) separates tests, browser checks, deployment records and the funded test.

## Limits and trust boundaries

- One funded CARS Buy has been verified through localhost. Real Sell, DCA cycles, refunds, physical mobile handoff and a broad wallet/device matrix remain acceptance work.
- Polling can miss brief conditions. Provider outages, liquidity, slippage and network congestion can delay or prevent fills; activation guarantees neither execution nor a price.
- Visual graphs support one-shot actions, bounded to 100 blocks and 200 connections. DCA is configured through Automations. Trailing stops and backtesting are not implemented.
- Token-2022 and frozen balances may be displayed but are not executable targets. NFTs, LP positions, staking positions and unreviewed extensions are outside the MVP. Imported balances are snapshots.
- The execution reserve is service-held. Off-chain controls depend on the operator and worker, and retained upgrade authority can replace the shared program. This project does not claim an independent security certification.
- An uncertain transaction must reconcile its original signature. It cannot be assumed failed or safely replaced. The local funded test did not exercise every outage/recovery path or prove sustained uptime.

## Hackathon

Built in December 2026 for the [Long Tail CoinGecko × Superteam hackathon](https://superteam.fun/earn/hackathon/long-tail), targeting [Trading & Financial Markets](https://superteam.fun/earn/listing/long-tail-trading-and-financial-markets-with-coingecko-data). The project combines CoinGecko-backed signals, independent trade actions, a visual editor and form, persistent automation, owner-funded execution budgets and a Solana strategy vault.

The funded result above is a real mainnet transaction. Historical Demo recordings and synthetic fixtures are not presented as funded results. The public demo is linked above; the owner handles the final hackathon submission.

Product analytics and privacy boundaries are documented in [analytics](docs/analytics.md). Branding remains in `public/brand/oskren/`; component notices are in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
