# Activation and Plans verification — 15 December 2026

Live automation activation is one owner-approved operation: review the allocation and costs, sign its funding transaction, then let the server confirm the transaction, verify the current policy and allocation, and start monitoring. A nullable, explicit activation request binds this continuation to the reviewed strategy revision. Historical requests are not opted in by migration.

The database-backed tests cover confirmation after browser closure, repeated submission, recovery between confirmation and arming, existing funded vault recovery without another deposit, cancellation before submission and after confirmation, and the confirmation/cancellation lock race. Missing funds, spent allowance, frozen/revoked policy, configuration changes and stale revisions cannot report successful activation. Submitted transactions retain their original reconciliation path. Tests use provider/chain fixtures, not real funds.

**143 tests across nine files passed**, along with TypeScript, formatting and diff checks. A read-only independent source review found no material activation blocker. The production image build and independent read-only release verification passed; deployment evidence is recorded below.

Local browser checks used a separate database schema with Live execution disabled. A canonical SOL token was registered, a simulated 1-USDC buy strategy was activated with an unmet start condition, and Plans reported Monitoring. Pause/resume, keyboard-operated Details and Demo/Live switching worked. Eight cases covered 320, 390, 768 and 1440 CSS pixels in both themes without horizontal overflow. An additional mobile expanded-details check passed. Wallet extensions emitted their existing provider-injection collision; no application error was observed. Temporary theme and viewport changes were restored.

Plans, Activity and the overview use mode-scoped queries. Demo and Live retain immutable execution modes in shared database tables; this is logical separation, not separate database servers. Canonical wrapped SOL displays as SOL in trade controls while retaining its mint, exact balance and a wrapped-balance explanation. Native wrapping/unwrapping was not added.

## Owner-authorized old-plan cleanup

A fresh database dump was catalog validated and its offsite copy matched SHA-256 `ff144fa9667da98fe490007ad0d4eafb5acabffd50d4d62fe326e2d7db3f4bff` before cleanup. Read-only chain checks found no initialized vault or occupied token account for the sole expired, unsigned initialization request. No unresolved Live execution was present.

The guarded database transaction removed **9 automations, 14 graph plans and 12 graph runs**, plus their related request/event/job records. Remaining plan/run/automation counts were zero. Transactional digest checks preserved account count, portfolio balances and baskets. Wallet ownership and credentials were retained. A fresh post-cleanup release backup was independently validated. This maintenance did not sign a transaction, move funds, revoke a funded vault or activate Live trading.

Funded Jupiter execution, physical wallet-provider behavior and a complete device matrix remain unverified. No claim of funded unattended settlement is made by these checks.

## Deployed release

Release `20261215T152845Z-a1df4b3c632b` uses exact application source `1d7720be8ec000412440d03b64b3d82a5845487c`. Independent read-only checks confirmed this source on both public domains, ready database/worker health and preserved PostgreSQL, unrelated container identities, proxy configuration and worker-only signing mount. The existing single-owner pilot configuration and mainnet program were unchanged.

The restored post-cleanup database passed activation JSONB, mode index and pending-activation index checks, repeated migration without account-state changes, and credential persistence/revocation checks. Before cutover, a fresh quiesced backup was catalog validated. [Whitelisted release evidence](activation-release-2026-12-15.json) records provenance and the distinction between local fixture/browser checks and actual deployed observations.

Public browser verification passed on `/plans`: the mode selector and separate “No Demo plans”/“No Live plans” states were visible, the create-automation links carried the corresponding mode, and the removed plan rows were absent. Demo mode was restored. The existing verified wallet session was preserved without connecting or signing. No imports, plan creation, activation or wallet actions were performed; no public viewport/theme settings changed, and temporary tabs were closed. This release performed no wallet signing, funding or Live activation; funded settlement remains unverified.
