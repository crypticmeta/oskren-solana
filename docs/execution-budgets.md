# Execution budgets and refunds

The [public Live release](verification/public-live-budgets-2026-12-15.md) deploys owner-funded execution reserves for public Live plans. App/worker health, public access boundaries and the additive schema have been verified. That release record did not establish a funded Jupiter swap or real refund. The later [local-mainnet CARS test](verification/local-mainnet-cars-2026-12-16.md) verified one finalized 10 USDC buy receiving 61.029093 CARS and its execution fee accounting. It does not establish a real refund, closed-browser execution or successful production-origin wallet signing.

## What activation funds

**Activate** reviews the trading allocation and a default **1,000,000 lamports (0.001 SOL)** execution reserve. The owner also pays the initial funding transaction's network fees and vault account rent, as displayed by their wallet. Those initial costs are separate from prepaid execution credit.

A standalone automation has one execution budget. A visual graph shares one budget across its child actions and funds it once, alongside one member of the reviewed batch. Several targets may still require several vault-funding transactions. Monitoring waits for the full allocation and the verified execution credit.

The reserve is service-held SOL credit. It is sent to the configured execution wallet and recorded against the immutable account, original owner, execution wallet and logical plan. Trading tokens remain in their separate owner-controlled strategy vaults. This is a custody and accounting distinction: the existing vault program does not hold or enforce this SOL credit ledger.

A portion of each budget is protected for refundability. Its floor is the network's zero-data account minimum plus a conservative maximum refund-fee buffer. With the currently used minimum, the default protected balance is 940,880 lamports; runtime checks refresh the network minimum. This protected amount remains part of the owner's refundable credit. It is not an extra platform charge or a separate on-chain rent payment for every plan.

The UI distinguishes the total SOL reserve from the amount available for trades. The default supports a few ordinary transactions while preserving refund capacity. It is not a promise of a fixed transaction count: network fees, failed attempts and the selected strategy determine consumption. Top-ups add credit to the same budget.

## Fee accounting

Before signing an automated attempt, the worker checks the funded policy and current conditions, obtains the exact message fee and reserves credit atomically. It checks both that plan's spendable balance and the pooled execution wallet's liabilities, pending commitments, account minimum and refund buffer. An under-backed pool blocks new spending rather than consuming another owner's credit.

The current server ceiling is 50,000 lamports per automated transaction. Trade reservations also obey per-account and global rolling daily limits: 10,000,000 and 100,000,000 lamports respectively. Refunds retain their own fee ceiling but are independent of daily trading quotas. These limits are operational circuit breakers; they do not authorise spending without prepaid credit.

Signed transaction bytes commit to the database before broadcast. A reservation binds to one signature. Finalized receipts must match those exact signed bytes before the ledger records the actual `meta.fee`. Landed failed transactions consume network fees too. Duplicate receipts and rebroadcasts do not charge the same signature twice. Every retained attempt is reconciled, including earlier attempts superseded by a permitted retry.

An unchanged strategy nonce can prove that a trade did not execute. It cannot establish that a failed transaction paid zero network fees. Missing or contradictory fee evidence keeps the reservation locked. Low spendable credit blocks another signature; a verified top-up allows eligible work to continue. Unsigned preparation failures use bounded retries and backoff rather than unlimited signing or provider polling.

## Top-ups

The owner reviews and signs a transfer for the displayed reserve amount. Each request includes a unique plan/request reference. Exact signed bytes are staged durably and retried unchanged. Credit is added only after a finalized successful receipt verifies the original transfer. A signature cannot credit two plans or be credited twice.

Unsigned reviews can expire without expiring the plan or its already credited balance. A submitted top-up remains unresolved until chain evidence establishes its outcome. The server cannot assume it was never broadcast merely because its own send count is zero: the owner already possessed a broadcastable signed transaction.

## Refund unused SOL

Stop or cancel the plan, or wait until it has fully completed. Pending actions, scheduled exits, remaining repetition cycles, unresolved transaction costs and pending reserve operations must be resolved before refunding. The server rechecks eligibility when the refund is confirmed and before the worker signs it.

**Refund unused SOL** reviews the amount returned and the network fee. The payout is the remaining credited balance minus that fee. The only recipient is the budget's original verified owner. Refunding execution credit does not withdraw trading tokens, revoke vault authority or close vault accounts; those retain their existing owner recovery controls.

The web process authorizes the reviewed refund and atomically reserves its principal and fee. It does not hold the executor private key. A worker checks the network, eligibility, exact fee and unsigned simulation, then signs and commits the resulting transaction. A later phase commits broadcast admission before sending those bytes to RPC. Unknown published outcomes remain reserved; failed landed refunds charge their actual fee and restore their untransferred principal to available credit.

An unsigned authorization can expire safely. A worker-signed refund can also release its reservation if it conclusively expires before any broadcast admission and its signature/bytes remained private to the service. The API hides an unadmitted refund's signature and never returns its signed bytes. Once broadcast admission is recorded, missing history or expiry alone cannot release its funds.

Each plan retains its own refundable floor. Refunding one plan therefore leaves other funded plans able to refund in turn, without requiring a new operator subsidy. The last refund may drain the execution wallet exactly to zero; otherwise the network minimum is preserved. If the remaining credit cannot cover a refund fee, the service does not promise a fee-free payout.

## Verification and operating boundary

PostgreSQL constraints, scoped owner checks, atomic reservations, unique deposit/signature records and durable outboxes enforce the accounting path. Provider fixtures exercise successful and failed fees, replay, concurrency, unknown outcomes, worker-only signing, broadcast admission and pooled refund conservation. These checks do not establish a completed mainnet swap or refund.

Deploy the additive budget schema together with the compatible web and worker. Keep the execution key mounted read-only in the worker only. The public web needs its public address, network configuration and database access. All participants require wallet verification and valid funding; there is no participant allowlist. The operator's global execution switch remains available.

The Solana strategy-vault program and ABI are unchanged by this revision. A separate on-chain fee escrow would require a different custody and settlement design; it is not implied by these service-held credits.
