# Self-hosting Oskren

The hosted application is [app.oskren.space](https://app.oskren.space), with the landing page at [oskren.space](https://oskren.space). Hosting availability is separate from execution validation. The [local-mainnet CARS test](verification/local-mainnet-cars-2026-12-16.md) verified one finalized 10 USDC buy receiving 61.029093 CARS through the vault flow. Production-origin wallet signing remains unresolved; this local result does not verify the hosted activation flow, closed-browser execution or real refunds. The [public execution-budget release](verification/public-live-budgets-2026-12-15.md) exposes verified-wallet Live participation only; its deployed app, worker and additive schema are verified. Historical Demo checks describe earlier releases.

For development, follow the [README](../README.md). The repository does not contain hosted credentials, database backups or private release records. Publishing this repository does not deploy changes to the hosted app.

Persistent strategies and vault execution are documented in [unattended automation](unattended-automation.md). Its Solana program is a separate deployment artifact; the [hosted mainnet deployment](strategy-vault-mainnet-deployment-2026-12-15.md) has been verified. Keep `AUTOMATION_ENABLED=false` until the deployed program, operator delegate and owner-funded execution have been verified. The optional `compose.automation.yml` overlay mounts the delegate's protected key file only into the worker; set its public `AUTOMATION_EXECUTOR_ADDRESS` for both worker and web. The web service does not need the signing file. Build targets and generated deployment keypairs are excluded from Docker context and Git.

## Production services

`compose.production.yml` separates PostgreSQL, migrations, the evaluator worker and the web application. The web container publishes only `127.0.0.1:3310`; the database is not published. An existing HTTPS reverse proxy must reach the web container through the configured Docker network. The application image runs as the unprivileged Node user.

Requirements: Docker with Compose, an HTTPS hostname, a reverse proxy, a CoinGecko API key and a mainnet Solana RPC endpoint. Jupiter access must be available before attempting funded execution. No application or infrastructure account is provisioned by these files.

## Configuration

```bash
cp .env.example runtime.env
chmod 600 runtime.env
```

Edit `runtime.env` locally:

- Set independent random `POSTGRES_PASSWORD` and `SESSION_SECRET` values.
- Set `DATABASE_URL` to `postgresql://oskren:<URL-encoded-password>@postgres:5432/oskren`, replacing the placeholder with the same database password, URL-encoded as necessary. These names match the production Compose service.
- Set `APP_URL` to the exact public application origin, for example `https://app.example.com`. Wallet challenges, cookies and mutation-origin checks depend on it.
- Configure server-side CoinGecko and RPC credentials; add `JUPITER_API_KEY` when required by your provider access. Never place them in `NEXT_PUBLIC_*` variables.
- Public participation has no owner allowlist. The legacy `AUTOMATION_ALLOWED_OWNER_ADDRESSES` setting is ignored by this source revision; wallet verification, policy checks and execution-budget limits remain enforced. `AUTOMATION_ENABLED` remains the global switch.
- Add `OSKREN_IMAGE=oskren:local` and `PROXY_NETWORK=oskren-proxy`, or use your own image tag and existing reverse-proxy network name. `PROXY_NETWORK` is required; the configuration contains no private hosting-network name.

For the worker signing overlay, remove `AUTOMATION_EXECUTOR_KEYPAIR_FILE` from the shared `runtime.env` copied from the example. Put only that host-path setting in a separate protected `automation.env`, and retain both environment files and both Compose files for migration and app operations. For example:

```bash
docker compose --env-file runtime.env --env-file automation.env -f compose.production.yml -f compose.automation.yml up -d --no-deps worker web
```

The worker user must be able to read the protected file; web must receive neither its mount nor its key-file variable. Owner-approved plan activation funds the execution reserve described in [execution budgets and refunds](execution-budgets.md).

Never commit `runtime.env` or paste its contents into an issue. Configure the reverse proxy for HTTPS and the same application origin. The included Oskren marketing links/metadata target the Oskren domains; adapt branding and marketing routing for a separate installation.

If the landing hostname restricts static asset paths, include `/fonts/*` alongside `/_next/*`, `/brand/*` and `/social/*`. The landing page and app use the self-hosted Geist Variable font bundled under `/_next/static/media/`; verify the font response on both hostnames after deployment. Retain `/fonts/*` routing for older assets and cached clients.

## Build and start

Create the proxy network only if it does not already exist, then attach your reverse proxy to it:

```bash
docker network create oskren-proxy
```

Build from the reviewed checkout and start the database:

```bash
docker build -t oskren:local .
docker compose --env-file runtime.env -f compose.production.yml up -d postgres
```

Run the additive migration before starting application services:

```bash
docker compose --env-file runtime.env -f compose.production.yml --profile ops run --rm migrate
```

Start the worker before exposing the new web application:

```bash
docker compose --env-file runtime.env -f compose.production.yml up -d worker
docker compose --env-file runtime.env -f compose.production.yml up -d web
```

Inspect service health and test the local upstream:

```bash
docker compose --env-file runtime.env -f compose.production.yml ps
curl --fail http://127.0.0.1:3310/api/health
```

The health endpoint checks database/worker readiness. Confirm advancing price observations through the app as a separate provider check. Healthy containers do not establish successful wallet signing or funded settlement.

## Updates and recovery

Back up the database privately and verify the backup can be read before applying a release. Build and record an immutable image identity, run migrations, then replace the compatible worker before exposing web changes that create new plan types. Preserve schema additions and the graph-aware worker when rolling web code back.

A production installation needs its own backup retention, secret management, TLS renewal and availability monitoring. Keep database/admin interfaces private. Do not expose a development server as the production upstream.

For the implemented quote, signature, submission and reconciliation contracts, see [vault automation](unattended-automation.md), [execution budgets](execution-budgets.md) and the [legacy per-swap approval contract](live-execution.md). Current verification limits are in [verification](verification/README.md).

## Verified hosted release

The [15 December 2026 release record](production-release-2026-12-15.md) identifies each deployed source and its observed checks, including earlier simulated checks. The later [public execution-budget record](verification/public-live-budgets-2026-12-15.md) identifies that separate deployment and its verification boundaries. The latest verified production source is `da8743c80e103e379ff13e008869b0f64aa247a8`; see the [current hosted release](verification/hosted-release-2026-12-16.md). A later [local-mainnet CARS test](verification/local-mainnet-cars-2026-12-16.md) verified a finalized 10 USDC buy receiving 61.029093 CARS. Production-origin signing, execution after closing the browser, and real refunds remain unverified. The editable-review and signing-recovery source is now deployed; hosting health remains separate from a new funded production-origin test. That installation uses both environment files and the worker-only signing overlay; retain those inputs for future service operations.
