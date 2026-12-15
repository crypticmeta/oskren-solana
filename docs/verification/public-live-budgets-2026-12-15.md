# Public Live execution budgets — 15 December 2026

## Deployed artifact

Runtime source: `6b5dedc8473737fb6157ac8f8e7a4566ced2d9a4`.

Release: `20261215T173518Z-8778e69dc721` on `oskren.space` and `app.oskren.space`. Public `/release.json` identifies the running code; documentation-only updates may follow it.

The web and worker deploy public Live participation for any verified compatible wallet, owner-funded execution reserves and owner refunds. Demo is removed from the product, public API and worker. The Solana program and ABI are unchanged; this is an app/worker release, not a new contract deployment.

## Verified boundaries

- Seven public HTTP checks passed: exact release on both domains, health responses, wallet-only state without fake holdings, wallet-default automation queries, and HTTP 410 for an explicit retired paper-mode request.
- Web, worker and database are healthy. Public Live and delegated execution are enabled; the legacy owner allowlist is blank. The executor signing file remains mounted read-only in the worker only.
- Additive budget migrations and their idempotence checks passed. Existing 19,642 accounts, four plans and two runs were preserved.
- A fresh 2,474,062-byte cutover backup has SHA-256 `d2f3b7e081dfac0f06e79d898562f3e075d211e54f015dd19218c197913abf12`. The offsite copy matched that exact size and hash, its restore catalog was validated, and the private deployment receipts were copied with restrictive permissions.
- TypeScript, 15 affected UI checks and the release image build passed.
- The latest full test run passed 875 of 876 tests. One 15-second worker-fairness case timed out under the full-run load; its isolated rerun passed both fairness tests. An earlier full run passed 875 of 875 tests before the added top-up-copy regression. The timeout remains a full-run limitation, not an all-tests-passed claim.
- Clearly labelled local UI fixtures exercised 390, 768 and 1440-pixel layouts in light and dark themes, activation/top-up/refund dialogs and keyboard interaction. Fixtures were removed before the release commit. These were presentation checks, not funded transactions.

Public browser checks in the Crypticmeta Chrome profile confirmed that a retired `mode=demo` link canonicalizes to the Live-only visual editor without a mode chooser. The verified wallet session and saved Live records persisted; historical paper records were hidden. Plans had no horizontal overflow at a 390-pixel viewport, and the public landing page showed the new activation/reserve/refund copy with working custom FAQ disclosures. Responsive overrides were reset and temporary tabs closed.

Those browser checks performed no plan writes, balance imports, signatures, funding, trades or refunds. Console observations contained wallet-extension `ethereum`/`isZerion` injection collisions; no application runtime error was observed.

A local unsigned mainnet simulation exercised initial funding of 10 USDC plus the default 0.001 SOL execution reserve with a cold, zero-balance execution account. It used the actual configured program, consumed 38,794 compute units and produced a 720-byte transaction. The simulation neither signed nor broadcast funding and does not prove a Jupiter trade or refund.

## Financial behavior in source

Activation bundles one reserve per logical plan with its trading allocation. Exact finalized deposit evidence credits the plan. The worker reserves network costs before signing, records actual finalized fees for successful and failed attempts, and retains unknown costs. Protected balances preserve refund capacity; per-owner/global limits and pooled solvency checks constrain new spending.

Refunds return reviewed unused credit, less the refund network fee, to the original owner after the plan is terminal and pending costs resolve. Web authorizes an unsigned request; worker-only signing, durable signed bytes and committed broadcast admission precede sending. Private unpublished expiry and published unknown outcomes have distinct recovery rules. See [execution budgets](../execution-budgets.md) for custody and accounting details.

## Not yet verified

No money was moved or transaction signed during deployment or these checks. A real funded automatic Jupiter swap and a real owner refund remain unverified. Tests using provider fixtures, unsigned mainnet simulation, public HTTP checks and healthy deployment must not be presented as funded execution or independent contract certification.
