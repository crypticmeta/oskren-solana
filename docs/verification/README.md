# Verification and execution status

**Live mode has not been tested end to end with a funded user wallet.** Its quote, signature, submission and reconciliation code is implemented; synthetic signatures and mocked provider/RPC responses do not establish a successful real swap.

The current product, public API and worker expose Live wallet execution only. Demo is retired; earlier simulated records and screenshots remain dated historical evidence. Imported wallet balances remain snapshots, and missing or stale observations remain unavailable.

## Latest release

The [public Live execution-budget release](public-live-budgets-2026-12-15.md) records deployed runtime source `6b5dedc8473737fb6157ac8f8e7a4566ced2d9a4`, release `20261215T173518Z-8778e69dc721`. Both public domains return the exact release, web/worker/database health passes, wallet-only API boundaries are verified, the legacy owner allowlist is blank, and budget migrations preserve existing data. Activation includes a default refundable 0.001 SOL reserve. The existing Solana program is unchanged.

Local unsigned mainnet simulation exercised initial funding with 10 USDC plus the SOL reserve. Financial fixtures and browser checks cover their named boundaries; neither proves a funded swap or refund. See the release record for the full-suite timeout and isolated rerun, rather than treating deployment health as complete execution validation.

## Earlier releases

The [Activate-and-monitor review](activation-flow-2026-12-15.md) and [release evidence](activation-release-2026-12-15.json) identify source `1d7720be8ec000412440d03b64b3d82a5845487c` and its earlier private-pilot, separate-mode behavior. Those checks and screenshots describe that release; Demo and the participant allowlist are no longer current product behavior. Historical plans and results were preserved, not converted into permissions.

## Evidence boundaries

| Area                        | Status                                                                                                            |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------- |
| Hosted app and landing page | Deployed at the public Oskren domains; availability is separate from Live execution                               |
| Historical simulations      | Retired from the product; earlier real-price simulated checks remain dated records                               |
| Token discovery             | Public API search and canonical SOL/WSOL presentation checked in the in-app browser                               |
| Rule editor                 | Drag/drop, modal edits, independent actions, themes and mobile layouts checked during development                 |
| Live execution              | Implemented and fixture-tested; funded wallet end-to-end validation remains outstanding                           |
| Wallet compatibility        | Extension discovery/UI and API boundaries checked; complete user-owned provider/device matrix remains outstanding |
| Profitability               | No profitability claim or historical performance result                                                           |

The first three [historical screenshots](../screenshots/) were captured from the public site on 15 December 2026 using the crypticmeta Chrome profile. The fourth, `automation-setup.jpg`, now shows the shared Sell picker in an isolated local Demo environment running the then-deployed image from source `5694552ca66cf6da0e097c2966fadcfb38bbfb89`. Its RAY 9.393985 holding follows a simulated purchase. Workspace captures use disconnected Demo mode with sample holdings and simulated trades. Public token mint addresses are not wallet identifiers. No wallet connection or signing was part of those captures. The [final UI audit](final-ui-audit-2026-12-15.md) records the responsive checks, autosave and condition-preview verification separately from funded Live execution.

The later [automation setup review](automation-stepper-2026-12-15.md) covers the Trade → Trigger → Review form, 24 local responsive/theme cases, focused errors, save/activation recovery and a local simulated buy. Its earlier empty-form mobile screenshot has been replaced by the Demo holdings-picker capture described above. [Deployment evidence](automation-stepper-release-2026-12-15.json) identifies its exact application source and preserves the distinction between a configured private pilot and unverified funded execution.

The [shared token-picker review](shared-token-picker-2026-12-15.md) records 87 focused tests, eight local responsive/theme cases and the exact public Buy/Sell search checks. [Release evidence](shared-token-picker-release-2026-12-15.json) confirms the deployed source, health and preservation checks. Public browser verification performed no imports, activation or wallet actions; it did not create the simulated RAY holding shown in the separate local screenshot.

## Run checks locally

Use the [setup instructions](../../README.md) with a local database and private `.env`, then run:

```bash
npx next typegen
npm run typecheck
npm test
npm run build
```

Next.js generates its route declarations before type checking. PostgreSQL integration tests use temporary schemas and remove those schemas afterward. Use a development/test database, never a production database. Without a configured `DATABASE_URL`, database-dependent suites skip; a green non-database run is not full integration evidence.

The suite covers condition evaluation, graph validation, independent one-shot actions, reservations, exact amounts, stale observations, session isolation, wallet challenge/replay boundaries, token identity/program restrictions, search ranking, share links, cancellation, retries and fixture-driven Live policy/reconciliation.

On 8 December 2026, public-repository preparation passed **500 tests across 43 files** with PostgreSQL integration enabled, generated route types, TypeScript and a production build. Public files were also reviewed for private operational data and scanned for secrets. These checks do not establish a mainnet transaction.

The same day's canvas review reproduced a Buy card covering an existing Condition, making the Condition's connectors appear to belong to Buy. The graph itself still contained Signal → Condition → Sell, and server validation rejected direct Signal → Buy or Buy → Sell connections. The fix places new cards outside existing measured bounds and labels disconnected actions without internal IDs. The Codex in-app browser verified that interaction locally on desktop and at 390px, including a valid shared Condition feeding Buy and Sell.

The canvas fix was deployed to [app.oskren.space](https://app.oskren.space/rules) on **8 December 2026**, as release `20261208T044130Z-3f4ac8cfc337`, from application commit `eb0742b`. Public in-app browser checks passed at 1280px and 390px with no block overlap or horizontal page overflow. All **20 sampled rollout checks** passed; independent checks confirmed healthy services and preserved database/runtime settings. Existing draft positions are retained: use **Arrange blocks** once for a draft that already contains overlapping cards. No funded wallet execution was tested during deployment.

## Saved-plan editing — 9 December 2026

Implemented draft updates in the existing canvas, confirmed stopping of unstarted monitoring, and **Edit copy** for plans with execution history. Server checks enforce ownership, draft-only updates and configuration revisions. Editing preserves the original execution mode and never restarts monitoring automatically. Revision conflicts retain local edits, with explicit confirmation before loading the latest saved version.

Local verification passed **553 tests across 46 files**, with PostgreSQL integration enabled, generated route types, TypeScript and formatting checks. Coverage includes concurrent saves, worker/edit races, stale activation reviews, reservation release and rollback, execution-history guards, full graph restoration, legacy basket versions, original mode and isolated recovery keys.

The Codex in-app browser verified copying a completed Demo plan, updating a draft without changing its identity, reload recovery, retaining unsaved work during a revision conflict, explicit replacement with the latest saved version, and cancelling edits. A simulated monitoring plan required confirmation before returning to a draft; cancelling that edit did not restart it. The editor and block controls were checked at desktop width and a 390px emulated viewport, along with unavailable-plan recovery. No wallet connection, signature or funded execution occurred.

Deployed to [Plans](https://app.oskren.space/plans) on **9 December 2026**, as release `20261209T131456Z-f5a2950d9d41`, from application commit `62e5d31`. Public in-app browser checks confirmed legacy Demo copy conversion, preserving the original results, saving an edited draft under the same plan ID without increasing the plan count, reopening the updated settings, cancellation and a 390px editor without horizontal page overflow. All **20 sampled rollout checks** and **17 independent production checks** passed, including healthy services, fresh market data and preserved database/runtime settings. Production browser mutations used only an anonymous Demo draft; no real wallet plan was changed or activated.

## Midnight lines redesign release

The landing page and full app redesign were deployed on **10 December 2026** to [oskren.space](https://oskren.space) and [app.oskren.space](https://app.oskren.space), as release `20261210T114213Z-17e89e30874b`, from application commit `a86a2c6`. The original logo is unchanged. The illustrative landing rule watches SOL at or above $200, buys JUP with 50 USDC and independently sells 25% of BONK.

Before release, the full test run passed 553 of 554 tests; the worker scheduling case exceeded its default 15-second limit. Both scheduling tests passed in an isolated 19.54-second run with a 60-second limit. TypeScript, formatting and the production image build passed. The upstream font license retains its original whitespace.

Public browser checks confirmed the landing controls update the Demo link, the shared Solana example opens with matching independent graph actions, and the condition editor opens and restores focus when closed. Desktop and 390px layouts were checked. The landing host's static asset matcher was extended to include `/fonts/*`; browser checks then confirmed the self-hosted typeface loaded. No plan was saved or activated, and no wallet signature or funded trade was performed.

All **22 sampled rollout availability checks**, **17 final independent production checks** and **7 public content/asset checks** passed. Services were healthy, market observations were fresh, and the database container, runtime settings and 28 unrelated containers were preserved. The only proxy configuration change was the font asset path.

## Full UI and UX audit follow-up

Deployed on **10 December 2026** as release `20261210T142434Z-6d4d07a5d5f8`, from application commit `3b0671f`. The audit covered the landing page, Portfolio, Rules, Plans and Activity on desktop and emulated mobile, with both themes and representative synthetic Live outcome states.

Demo onboarding now leads with the wallet-free sample rule; introductory settings share the same Solana example across the product. Narrow rule editors offer readable Blocks and an optional Map without rewriting graph positions. Field errors remain beside their inputs, control boundaries have stronger contrast, and pending saves pause editing while preserving drafts and offering delayed guidance. Phone plan headers and Activity amounts reflow within the viewport. Activity uses neutral input labels so failed items do not imply funds were spent or sold. The original logo and line-based visual identity are preserved.

All **564 tests across 49 files**, TypeScript, formatting and the production image build passed. All **20 sampled availability checks**, **17 independent production checks** and **7 public content/asset checks** passed. Public browser checks verified the sample CTA, readable blocks, invalid-budget recovery and Activity tables fitting their 301px mobile content area. A controlled slow-save test used only a local Demo draft. No production plan was saved or activated and no wallet signature or funded trade was performed. Physical touch devices and Safari remain untested.

## Clean SaaS redesign release

Deployed on **10 December 2026** to [oskren.space](https://oskren.space) and [app.oskren.space](https://app.oskren.space), as release `20261210T165957Z-3e0b5ea509d3`, from application commit `5192734`.

The landing page, Portfolio, Rules, Plans and Activity use the new Geist/neutral/cobalt design system. The desktop canvas, intermediate compact navigation and phone block summaries share the same controls and modes. Plans and Activity add search/status/mode filters and expandable records. Portfolio basket allocations have token labels and partial-value states. Wallet connection has one shared header action. The original orca artwork is unchanged.

All **564 tests across 49 files**, TypeScript, formatting and the production image build passed. The release image was built from the committed source and verified by content fingerprint after import. A fresh database backup was catalog-validated before rollout. All **20 sampled rollout availability checks**, **17 independent production checks** and **49 public content/asset checks** passed. Both hostnames serve the exact release and the bundled Geist fonts. The database container, runtime settings, production Compose/proxy configuration and all 28 unrelated running services were preserved; the temporary stage was removed.

Public browser verification passed all five routes at 1440px and 390px with no document overflow or page errors. It confirmed Geist, one wallet-connect control on Portfolio, the neutral dark canvas and matching 100 USDC/50% Demo-link settings after changing the landing controls.

No production plan was saved or activated, and no wallet signature or funded trade was performed during deployment verification. Physical touch devices, Safari and funded settlement remain outside these checks.

## Remaining acceptance work

- Complete a real user-wallet connect/sign/import flow and its rejection/recovery states on the supported providers/devices.
- Validate a small funded Buy and Sell through quote review, explicit wallet approval, chain confirmation and reconciled balances before calling Live execution tested.
- Exercise real provider/RPC interruptions and unresolved-outcome recovery without replacement or duplicate submissions.
- Validate sustained operational behavior and current third-party access limits for the intended deployment.

See [the implemented Live contract](../live-execution.md) and [self-hosting](../deployment.md). The repository intentionally excludes historical private deployment records and obsolete milestone screenshots.
