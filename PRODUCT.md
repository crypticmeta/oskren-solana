# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

People building and monitoring entry and exit rules for Solana tokens. The main jobs are connecting market signals to explicit Buy/Sell actions, funding automatic execution, and reviewing plans and outcomes.

## Product Purpose

Oskren lets users visually connect a market signal, price conditions, Boolean logic and independent Buy/Sell actions. The signal token can differ from the traded token. Users should be able to approve a Live allocation once, close the app and let the worker monitor and execute matching actions without watching the market or approving each trade.

## Operating Context

A public landing page introduces the product; the app contains Portfolio, Rules, Plans and Activity. The user confirmed that the redesign covers the landing page and full app and should make the product more distinctive.

## Capabilities and Constraints

- Preserve existing routes, graph editing, token search, saved-plan editing, activation, monitoring, retries, sharing and wallet flows.
- Live wallet execution is the sole product mode. Public routes and the worker reject or exclude simulated work. Historical simulated records remain stored without appearing as live funds or granting authority.
- Live is experimental and a funded Jupiter swap remains unverified. Both editors support explicit vault activation through the same execution engine. The public execution-budget app and worker deployment is verified in docs/verification/public-live-budgets-2026-12-15.md; funded execution remains a separate unverified boundary. Historical wallet-approved graph plans retain their approval model and are never converted automatically. Login never grants trading permission.
- A new strategy chooses a single Buy, a single Sell, or optional DCA. Conditions control activation, installments, pause/resume, stop and separate position exits. Repetition is explicit and budgeted. Signal assets and trade targets are independent.
- Accounts, strategies and history persist without scheduled expiry. Browser credentials rotate and can be revoked separately. Execution never depends on an open browser or cookie lifetime.
- Missing or stale data blocks affected evaluations. Do not imply guaranteed fills or verified funded execution. The vault deployment is verified in docs/strategy-vault-mainnet-deployment-2026-12-15.md; the engineering review is not independent security certification.
- Preserve light/dark themes, mobile navigation, accessibility, reduced motion and clear recovery states. The Visual editor is the default; Automations remains available. Changes save automatically, and activation always requires an explicit review. Workspace settings are removed.
- Optional Automations setup uses Trade, Trigger and Review steps with preserved progress, optional naming and advanced controls disclosed on demand. Saved-strategy management belongs in Plans rather than beneath the setup form.
- Both editors reuse the searchable token modal. Buy supports name, symbol and mint discovery with server-confirmed registration. Sell and DCA Sell offer only eligible positive available balances in the verified wallet, with amounts shown.
- Live automation activation is one durable operation: review, owner-signed funding, confirmed allocation/policy checks and automatic monitoring. Pending, failed or unsigned funding never appears as active. The worker completes an explicitly requested activation after browser closure, and cancellation preserves fund recovery without later auto-arming. Current views show wallet records only; historical mode identities remain immutable in storage.
- New Live visual graphs freeze exact per-action allocations and preserve connected Buy/Sell conditions, including unknown/stale-data behaviour. Multiple targets can require several isolated vaults and funding transactions in one approval batch. Monitoring starts only after every allocation is confirmed and checked. Actions execute independently, not atomically, and sale proceeds do not fund another action's initial allocation. Funding does not guarantee that a market opportunity will be observed or a trade will fill.
- Activation bundles a default 0.001 SOL prepaid execution reserve with trading funds, once per logical plan. Any compatible verified wallet may participate. Actual finalized network fees, including landed failures, are charged against this service-held SOL credit; trading assets remain in the owner-controlled vault. Per-plan protected refundable balances, atomic reservations and owner/global spending limits prevent unmetered sponsorship. Low spendable credit blocks signing until topped up. Stop/complete the plan and resolve pending costs before refunding unused SOL, net of its reviewed network fee, to the original owner. Web never holds the executor key; worker-signed refunds use durable outboxes and admission before broadcast.
- Canonical wrapped SOL uses SOL/Solana trading labels while preserving the actual mint and exact balances. Native fee funds and wrapped trading funds remain distinct; automatic native wrapping/unwrapping is outside the current execution implementation.
- Public deployment and social posts require separate user authorization.

## Brand Commitments

Keep the Oskren name and exact original orca logo artwork. Only color or background transparency treatments may change; never redraw, replace or alter its content. The current brief is a new modern, clean SaaS design across the landing page, full app and dashboard. Preserve the original logo artwork and all product semantics.

## Evidence on Hand

README.md and current source document the implemented mechanism and limitations. Existing logo: public/brand/oskren/oskren-logo-transparent-256.png. Existing screenshot and social assets are historical captures, not current market quotes. No customer, revenue or funded-trading claims are supplied.

## Product Principles

- Show how a signal becomes a trade decision.
- Keep market observations, previews, historical simulations and actual wallet transactions distinct.
- Make plan state and the next available action clear.
- Preserve explicit control over real funds.
