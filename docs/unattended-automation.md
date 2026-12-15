# Persistent automation

The [deployed public revision](verification/public-live-budgets-2026-12-15.md) opens Live participation to any verified compatible wallet and funds automatic execution from each plan's prepaid SOL reserve. Demo is removed from the product, public API and worker. The app and worker deployment at `da8743c80e103e379ff13e008869b0f64aa247a8` is verified in the [current hosted release](verification/hosted-release-2026-12-16.md). A later [local-mainnet test](verification/local-mainnet-cars-2026-12-16.md) verified one finalized 10 USDC buy receiving 61.029093 CARS. Signing from the production origin, execution after closing the browser, and a real refund remain unverified; the current hosting checks do not replace those funded acceptance checks. Earlier [graph activation](verification/visual-vault-activation-2026-12-15.md) and [mainnet program](strategy-vault-mainnet-deployment-2026-12-15.md) records describe their named artifacts. The existing vault program is unchanged.

## Product behaviour

Rules opens the visual editor by default. New Live visual graphs support one initial funding approval followed by unattended monitoring and matching one-shot Buy/Sell actions. Users can close the app after submitting funding; the server completes confirmation checks and activation. Historical wallet-approved graph plans retain their per-swap model and history, without automatic conversion.

Switch to **Automations** (or open `/rules?surface=actions`) for **Buy once**, **Sell once**, or optional **DCA**, using **Trade → Trigger → Review**. Back and Edit preserve the draft; optional lifecycle and execution controls stay behind disclosures. Each strategy has its own immutable definition after arming, runtime, execution intents, acquired-position ledger and activity. For visual graphs, an unsigned funding review leaves the draft editable and its allocation unreserved. Accepted signed funding freezes the reviewed revision. Standalone automation definitions retain their own approval boundary.

## Live visual graph funding

**Activate** requires the acknowledged graph revision and prepares the current wallet allocation for every Buy/Sell action. Preparation alone keeps the plan Draft and does not reserve its allocation. The server reserves the reviewed allocation and binds the graph when it accepts the complete signed funding batch. Each positive action/target allocation becomes an isolated vault strategy. Multiple targets can require several vaults and funding transactions, presented together for owner approval. Buy allocations spend existing USDC; Sell allocations use the selected available holdings. A Sell in the graph cannot fund another action's initial Buy allocation.

The server checks that delegated execution is enabled and the network matches, then prepares the allocation batch with one default 0.001 SOL execution reserve for the logical graph. The owner separately pays initial transaction fees and account rent. Confirmed execution credit, per-plan protected refundable balances and pooled solvency checks replace the old unmetered operator fee subsidy. The complete submitted signed batch commits to PostgreSQL before any member can broadcast. A persistent group continuation waits until every funding request confirms and every vault passes exact policy, remaining allowance and current full-allocation checks. Only then are all members armed in the same database transaction. An unsigned, partial or uncertain funding state is never Monitoring.

Each member evaluates the exact selected graph action through the existing graph evaluator, preserving connected conditions, shared branches and unknown/stale-data handling. It then uses the existing delegated execution worker. Actions remain independent one-shot trades; this is not an atomic multi-action transaction. The worker does not require a per-trade owner prompt or an open browser. Polling can miss brief conditions, and routing, fees, liquidity and network conditions can prevent or delay a fill.

Retry reuses unexpired prepared requests and reconciles original submitted signatures. Already initialized, correctly funded vaults are recovered without a second deposit; only remaining failed allocations are prepared again. The client retains an unresolved signed batch for submission retry. Cancelling serializes with activation and prevents future monitoring; already submitted transactions still reconcile. Funds remain in their vaults for owner recovery. Unsigned graph reviews remain editable; editing invalidates the old review and requires preparation for the new revision. After signed funding is accepted, create a copy to change the graph and use the original's withdrawal/revocation controls as needed. Historical graph actions retain their approval path, and vault graphs are excluded from legacy graph evaluation/execution.

If a member pauses or stops unexpectedly, the group reports Needs attention and pauses unfinished siblings; queued actions are cancelled while submitted transactions reconcile. A stopped or revoked member cannot be resumed into a running group. Normal group pause/resume preserves completed actions and never repeats them.

## Automation lifecycle conditions

Start, trade-while, pause, resume, stop and exit conditions are independent. Conditions support prices, provider-observed 24h volume and market cap, strategy P&L, UTC time windows, AND/OR/NOT, sustained conditions and threshold transitions. The API also supports price-change windows using persisted observations; a window needs real baseline history before it can evaluate. Liquidity predicates are rejected until a liquidity provider is integrated. Missing observations never become zero or satisfy NOT.

Strategy P&L uses that strategy's confirmed purchases, sales and marked remaining acquired holdings. It excludes network fees. Sell-only strategies lack an acquisition cost basis and cannot use this predicate. Market cap and 24h volume are asset-wide CoinGecko measures, not a selected DEX pool's liquidity. Dynamic token metrics remain unavailable when the provider does not supply them.

Unknown pause, stop or applicable exit controls hold new accumulation trades until the data recovers. Exit conditions apply to acquired positions. P&L controls are inapplicable before the first acquisition rather than being assigned a fabricated zero; unavailable market branches still hold any safety condition that could apply. Explicit position exits remain available when accumulation controls are unavailable.

Any compatible wallet can participate after verifying ownership and funding its plan. Participant allowlisting is removed. The operator can disable new automatic execution globally; owner recovery and settlement reconciliation remain separate. See [execution budgets and refunds](execution-budgets.md) for prepaid SOL custody, limits, actual fees and refunds.

No end date is required. Optional repetition has explicit cycle/cooldown limits and a lifetime allocation. DCA has installment size, interval, total budget and optional installment count. The scheduler selects the latest due slot after downtime; it does not burst missed purchases. Start conditions latch per cycle. Threshold crossings are observed at the provider polling frequency; a brief crossing between observations can be missed. Stop prevents future submissions and retains holdings; exit is a separate action against the strategy's acquired position. Submitted transactions continue reconciling.

## Accounts and sessions

The existing `sessions.id` is retained as the permanent account/state ID to preserve historical jobs and quote foreign keys. `browser_credentials` owns authentication separately; `wallet_accounts` uniquely binds verified wallet ownership to an account. Reconnecting on another device recovers the same account. Duplicate legacy wallet owners are quarantined for explicit recovery instead of merging balances or reservations.

There is no server-side scheduled account/session expiry. Credentials rotate after 30 days with a short in-flight grace period. Cookies are renewed with the browser-supported persistent lifetime; browser storage clearing, browser-imposed retention limits or explicit revocation can require reauthentication. None of those events expires strategies or stops settlement. `POST /api/session/revoke` signs out one or all devices without revoking vault authority.

Current balances are wallet snapshots, and vault holdings are independent of those snapshots. Historical simulated records remain in storage for audit and recovery of historical data; public routes do not create or run them.

## Owner-controlled vault

The program and ABI live in [programs/strategy-vault](../programs/strategy-vault/README.md) and `src/server/vault-protocol.ts`. Each strategy has a unique PDA, a USDC account and one classic SPL-token account. User wallet private keys never enter the backend. The operator holds a separate delegated key, used to pay network fees and request bounded swaps.

Initial authorisation is an owner-signed transaction that creates the immutable policy, creates the vault token accounts, and deposits the full lifetime input allocation. It includes the definition hash, allowed token pair, delegate, cumulative buy/sell limits, per-trade caps, optional end date and optional fixed exchange-rate floors. A buy strategy also permits selling its acquired vault tokens back to USDC. It does not grant access to the owner's other wallet funds. Initialisation requires SOL for network fees and account rent.

**Activate** owns this complete workflow. Preparing an initialization with explicit `activateAfterConfirmation` and the reviewed strategy revision durably records the requested continuation. Once the signed funding transaction finalizes and its execution credit is verified, the worker checks the exact policy, its remaining allowance and the full current input allocation, then atomically arms that revision and records activation. An independent confirmed-request sweep recovers a crash between chain confirmation and arming. It needs no browser or second activation click. Prepared and uncertain requests are not successful activations.

Repeat preparation reuses an unexpired unsigned request or continues reconciling the original submitted signature. A matching already initialized and funded vault can activate without a second deposit. Failed checks keep activation pending with an actionable error. Cancelling activation serializes with the confirmation transition; an already submitted transaction continues reconciling without permission to start monitoring. Existing historical initialization requests are never opted into activation by migration. Resume does not require replacing the original allocation after valid trades have consumed it.

The database preserves historical execution identities. Current public requests and the worker use wallet execution only; legacy simulated records are neither converted into permissions nor executed. Public list views show wallet plans and their related history.

The program enforces owner/delegate identities, canonical token destinations, allowed Jupiter route instructions, exact input debit, minimum output credit, cumulative/per-trade caps, optional expiry, nonce replay protection and an execution slot deadline. It rejects unsupported Token-2022 assets and unrelated vault-owned/delegated writable token accounts. Owner withdrawal goes to the owner's canonical token account. Revocation is irreversible for that vault; create a new strategy to grant new authority. Withdrawal and revocation remain owner actions independent of the executor key or enable flag.

The app's owner recovery flow discovers previously authorized vaults from saved initialization requests and validates their on-chain owner, strategy ID, PDA and token accounts. Recovery does not depend on current catalog eligibility, the current program setting, or executor configuration. If several historical initialized vaults exist for the same strategy, it reports the ambiguity for direct on-chain recovery. Receiving owner token accounts may retain their existing delegates/close authorities; the vault's custody accounts must have neither.

External market predicates and percentage slippage are backend-enforced. A policy hash binds the selected definition but does not prove an off-chain observation or enforce percentage slippage against an on-chain oracle. Optional fixed output/input floors provide an on-chain rate boundary. The configured Jupiter program and RPC evidence remain trust dependencies; this is not a claim of an audited strategy vault.

## Execution and recovery

PostgreSQL stores strategies, schedule checkpoints, unique intents, approvals, exact signed transaction bytes and append-only events. Wallet identities are unique across browser sessions. Each strategy has an isolated funded vault; concurrent strategies cannot spend each other's vault allocation.

Workers reserve a durable intent, refresh conditions and observations, read the on-chain policy, request Jupiter `/swap/v2/build`, enforce route/input/slippage limits, construct the vault CPI transaction, check fees and simulate using unsigned bytes. Signing follows remote validation, and signed bytes commit before broadcast. Legacy wallet-approved transactions likewise simulate the unsigned quote before persisting the owner's signed bytes. Retries use the same signed transaction. Leases are fenced; a stale worker cannot overwrite newer settlement. A confirmed fill must match the persisted signed transaction and input/output balance changes.

Timeouts and missing RPC history remain unresolved. A definitive failed transaction or finalized nonexecution proof permits bounded fresh-route retries, up to three signed attempts per intent. Exhausting that limit pauses for review/resume. Every signed attempt is retained. Unknown trade outcomes never permit replacement. A finalized trade-nonexecution proof does not establish zero gas cost; earlier fee reservations remain locked until finalized fee evidence resolves them. Legacy wallet-approved swaps also have durable dispatch and independent reconciliation. Operator disable stops new vault signing; owner on-chain revocation is the authoritative permission stop. Transactions committed before stopping may still settle.

## Run locally

Start the project PostgreSQL service, run `npm run db:migrate`, then run `npm run dev` and `npm run worker` as separate processes. Actual automatic execution requires the configured mainnet program and worker-only executor key. Production uses the existing separately managed worker container and persistent database; it is not a browser timer or web request cron.

Live setup uses these server-only environment variables:

| Variable                            | Purpose                                                     |
| ----------------------------------- | ----------------------------------------------------------- |
| `AUTOMATION_ENABLED`                | `true` permits new delegated execution; default is disabled |
| `AUTOMATION_VAULT_PROGRAM_ID`       | Actual deployed program ID, never a placeholder             |
| `AUTOMATION_EXECUTOR_ADDRESS`       | Public delegated address, shared with web and worker        |
| `AUTOMATION_EXECUTOR_KEYPAIR_FILE`  | Protected operator-owned Solana keypair JSON file           |
| `SOLANA_RPC_URL` / `HELIUS_API_KEY` | Mainnet RPC and settlement evidence                         |
| `JUPITER_API_KEY`                   | Server-side routing access where required                   |
| `COINGECKO_API_KEY`                 | Market observations                                         |

Plan activation and top-ups fund the executor through verified prepaid credits; users do not manually top up an unmetered shared subsidy wallet. The ledger protects each plan's refundable balance and the pooled fee payer's minimum balance. Do not substitute a customer's wallet key. The optional `compose.automation.yml` overlay mounts the protected executor file only into the worker; web approval preparation needs its public address. Deploy the additive migrations and compatible worker with the web release. Verify the configured program artifact, additive migrations, owner recovery and credit/refund boundaries before enabling new execution. Record funded mainnet evidence separately from provider fixtures and deployment health. No existing plan or wallet login is automatically converted into trading permission.
