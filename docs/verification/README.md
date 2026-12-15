# Verification status

A real **10 USDC → 61.029093 CARS** vault Buy has been verified on Solana mainnet through a **localhost application and persistent worker**. The transaction finalized successfully. [Funded test record](local-mainnet-cars-2026-12-16.md) · [Public transaction](https://explorer.solana.com/tx/2xacTrj2S9H1kLUA7frgoHJbFceRXYnLiR6gAP83ig2MyL9a7BpetyAbKvivGGGfSitLMEJW6buME8SDpgCdmWp7).

The scope matters: the latest recorded hosted source is `4b245838f3e70d9272e685e64f858243fc256fd8`. The newer editable-review and signing-recovery changes used locally are pending release. This test does not prove that the current public website completed that activation, that the browser was closed before execution, or that a real refund completed.

## Current evidence

| Area                | Evidence and boundary                                                                                                                                                                                               |
| ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Funded Buy          | One real 10 USDC CARS purchase, finalized on mainnet; exact debit, token credit, program-owned vault and execution fee checked.                                                                                     |
| Automatic execution | Owner approved funding; the persistent local worker executed the Buy without a second owner trade signature. This was not a simulated trade.                                                                        |
| Activation recovery | Local unsigned reviews remain editable Drafts. A complete accepted signed batch binds the revision and allocations. The focused graph/edit suites passed 51 tests; this does not replace release-wide checks.       |
| Execution reserve   | Actual plan UI showed 0.001 SOL deposited, 0.000005 SOL spent and 0.000995 SOL remaining. No real refund was attempted or claimed.                                                                                  |
| Current UI          | Fresh local graph, compact review, Activity and reserve [screenshots](../screenshots/) use real data. Graph/review presentation captures show an unactivated copy of the tested rule.                               |
| Program deployment  | [Mainnet deployment record](../strategy-vault-mainnet-deployment-2026-12-15.md) identifies the program and retained upgrade authority. Deployment checks are not independent security certification.                |
| Public Live budgets | [Dated release record](public-live-budgets-2026-12-15.md) records its named deployed source and unsigned/browser/fixture checks. Its earlier “not yet funded” statements describe that release's verification date. |
| Video               | A short product demo is prepared locally. A public link, upload and submission remain pending.                                                                                                                  |

The public product exposes Live wallet plans only; historical Demo records are retained without being converted to permissions. Dated simulated screenshots and release notes remain historical evidence, not examples of funded execution.

## Reproduce local checks

Submission preparation on 16 December 2026 passed the full local suite: **888 tests, zero failures and zero skips**, plus TypeScript, formatting and the optimized Next.js build. Temporary signing-diagnostic routes and helpers were removed before these checks. These results describe the prepared source, not a production deployment.

Follow the [README setup](../../README.md), using a development/test PostgreSQL database:

```bash
npx next typegen
npm run typecheck
npm test
npm run build
```

Database suites create and drop isolated schemas. They skip if `DATABASE_URL` is missing, so a passing run with skips does not establish database integration coverage. Provider/RPC fixtures use synthetic transactions and do not spend funds. Browser checks, funded mainnet checks and deployment health are separate evidence categories.

Focused review/edit regression checks:

```bash
npx vitest run tests/server.graph-vault.test.ts tests/server.plan-edit.test.ts tests/plan-edit.test.ts --maxWorkers=1 --fileParallelism=false
```

Those 51 tests passed locally after the activation state change. They cover editable unsigned reviews, stale revision rejection, cancellation, retained accepted outboxes, graph funding barriers and edit boundaries. No test count here implies all source changes have been deployed or independently audited.

## Remaining acceptance work

Real Sell and DCA execution, a real unused-SOL refund, additional wallet providers and physical mobile handoff still need funded/manual validation. Sustained uptime and real provider/RPC interruption recovery remain operational work. The observed Buy did not establish closed-browser execution ordering; no closed-browser proof is claimed.

See [vault automation](../unattended-automation.md), [execution-budget custody and recovery](../execution-budgets.md) and the [self-hosting guide](../deployment.md). Older documents describe the source and checks named in their dated records; the current funded result and release boundary are summarized here.
