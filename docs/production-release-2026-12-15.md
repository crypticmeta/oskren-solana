# Production release — 15 December 2026

## Latest: Activate and monitor, mode-scoped Plans and SOL labels

The release is running at [app.oskren.space](https://app.oskren.space): `20261215T152845Z-a1df4b3c632b`, exact application source `1d7720be8ec000412440d03b64b3d82a5845487c`. Independent read-only checks verified the exact release on both public domains, ready database/worker health, preserved account state, PostgreSQL, unrelated service containers, edge proxy configuration and the worker-only executor signing mount. Existing permissions remain restricted to one private pilot owner.

Live activation now binds the reviewed strategy revision to an explicit activation request: after the owner signs the funding transaction, the server confirms it, validates the policy and allocation, and starts monitoring. Existing historical requests are not opted in by migration. Plans, Activity and the overview remain scoped to Demo or Live. Canonical wrapped SOL displays as SOL while retaining its exact mint and balance; funding and withdrawal review explain that returned tokens remain wrapped. Native wrapping/unwrapping was not added.

The image build, restored-database migration, activation JSON and mode/pending-activation index checks passed. Repeated migration preserved restored state, and credential persistence/revocation checks passed. The archive SHA-256 is `a47333865b2a394042a085518de084ad4084676465fba1af3d31a5acea6beffe`.

The owner-authorized cleanup removed 9 automations, 14 graph plans and 12 graph runs after a validated backup and verified offsite copy. No initialized vault or occupied token account existed for the expired unsigned request. Post-cleanup plan/run/automation/request/intent/quote counts were zero; account balances, baskets, wallet ownership and credentials were preserved. Cleanup did not move funds or activate Live trading.

Local validation passed 143 focused tests across nine files, TypeScript, formatting and diff checks. Browser checks covered a simulated Demo activation with an unmet start condition, Monitoring, pause/resume, keyboard-operated Details, mode switching and eight responsive/theme cases. Public browser checks confirmed the Plans mode selector, separate Demo and Live empty states, matching mode parameters in their create-automation links, and absence of the removed rows. Demo mode was restored and the existing wallet session preserved. No imports, plan creation, activation or wallet actions were performed; public theme and viewport settings were unchanged. Existing single-owner pilot permissions are preserved; the funded test remains paused and funded Jupiter execution is unverified.

[Activation verification](verification/activation-flow-2026-12-15.md) and [whitelisted release evidence](verification/activation-release-2026-12-15.json) record the checks and limits. Previous releases below are historical.

## Historical: shared token selection and available Sell balances

The earlier shared token-picker release ran at [app.oskren.space](https://app.oskren.space): `20261215T143603Z-855a272068c2`, exact application source `5694552ca66cf6da0e097c2966fadcfb38bbfb89`. Automations now shares the Visual editor's searchable token picker. Visual Sell, Sell once and DCA Sell list positive available holdings from the selected mode and show their amounts; Buy retains market and mint search.

The production build, isolated database restore/migration and credential recovery/revocation checks passed. Cutover preserved account state, PostgreSQL, unrelated service containers, the edge proxy and the worker-only executor signing mount. Independent read-only checks confirmed the exact release on both public domains and ready database/worker health. The archive SHA-256 is `ba451118feceebddcef378ada681cbfcaf7317120ae5b1d89f435c2b16eeb9ca`; the matching image-content fingerprint is `4d58e41912aef0a61f2fe348423952f582a0aaf9f15694161f222d6609e6f9a6`.

Local verification passed 87 focused tests across five files, TypeScript, formatting and diff checks. Browser checks covered new token registration, positive/zero holding Sell filters, the empty Live state, acknowledged autosave/refresh and nested-modal Escape/focus recovery. Eight responsive cases covered 320, 390, 768 and 1440 CSS pixels in both themes without horizontal overflow. Public browser checks then confirmed three Raydium Buy-search results including the canonical mint, the three positive Demo Sell holdings and amounts, and no held-token match for Raydium. The original Buy selection was restored; no token import, activation or wallet action was performed.

The existing single-owner pilot configuration and mainnet contract remain unchanged. The funded test remains paused; this release performed no wallet signing, funding or activation and does not verify a funded swap. No anonymous mutation smoke was run against the existing pilot configuration.

[Scoped UI verification](verification/shared-token-picker-2026-12-15.md) and [public release evidence](verification/shared-token-picker-release-2026-12-15.json) separate local checks, deployment evidence and remaining limits. Prior releases below are historical. Later documentation-only changes do not alter the application source recorded above.

## Historical: step-by-step automation setup

The earlier automation setup release ran at [app.oskren.space](https://app.oskren.space/rules?surface=actions&mode=demo): `20261215T125027Z-a5fc6f02efac`, exact application source `1ba0c9eabb9908b58f917e43cc49228508f71413`. It replaces the previous app image with a Trade → Trigger → Review flow. DCA is optional, advanced controls are disclosed when needed, and saved automation management remains in Plans. Rules still opens in the Visual editor by default.

The production image build, isolated database restore/migration and credential recovery/revocation checks passed. Cutover took a fresh validated database backup and preserved existing account state, PostgreSQL, unrelated running containers, the edge proxy and the worker-only executor mount. Independent read-only checks confirmed the exact source on both public domains, ready database/worker health and the existing restriction to one private pilot owner. The image archive SHA-256 is `a1db3427ac1593a9b142ba679c1a423e9eee9a643d62969caf5aa977f2a6c5ee`.

Public browser checks confirmed the new Trade form, its mobile reflow and focused validation, the default Visual editor, and the existing prepared strategy's read-only review/authorisation continuation. The paused strategy retained its exact allocation, condition and limits. No authorisation, funding or real activation was performed. The original dark-theme preference and temporary viewport settings were restored after checking. Public console errors were limited to installed wallet-extension injection collisions.

The mainnet program was unchanged. The private pilot had been configured after the prior UI release; this deployment preserves that existing configuration. The funded test remains paused, the executor was not funded by this work, and a funded Jupiter swap remains unverified. The prior release's disabled/empty-allowlist statements below describe its historical deployment state.

[Setup verification](verification/automation-stepper-2026-12-15.md) records local browser checks and the full-suite scheduling timeout with its successful isolated rerun. [Public release evidence](verification/automation-stepper-release-2026-12-15.json) separates those checks from deployment and funded execution. The public mobile [setup screenshot](screenshots/automation-setup.jpg) was captured from this release. Later documentation-only commits do not change the deployed application source above.

## Historical: final UI release

The previous final UI release was `20261215T113452Z-6bcd0a85f3a3`, exact source commit `d8016294c82a7c5f9bb4cd3f7dcee741ee6f2318`. It superseded both the initial production release below and the intermediate `b7697e0` UI release. Its threshold correction preserves an entered value such as `10.004` in the node summary, generated description and activation review.

Independent checks confirmed the exact public release, healthy web/worker services and ready database/worker health. Deployment preserved existing account state, plans and runs, the PostgreSQL container, unrelated service containers and edge proxy configuration. The released image's configuration and filesystem layers matched the reviewed build. Its exported archive SHA-256 is `d16d571840412338e9239c6b1778d9a83a0a994a3194f94da3b44751785775b5`.

The existing mainnet vault program `TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk` and public delegate remain unchanged. This app release did not redeploy the contract. Automation remains disabled with an empty pilot owner allowlist, and only the worker receives the executor signing mount.

Post-release HTTP checks passed once: persistent account identity, a 400-day cookie, cross-origin write rejection, blocked Live activation and exactly one confirmed simulated 10-USDC Demo purchase through the worker. These checks did not move real trading funds or verify funded Jupiter execution. Before cutover, an isolated PostgreSQL restore encountered a temporary initialization-server shutdown; waiting for the final TCP listener fixed that readiness race, and the authorized retry passed migration/state preservation and credential roundtrip/revocation checks.

[Public final UI release evidence](verification/final-ui-release-2026-12-15.json) records the hashes, service checks and remaining limits. Private operational receipts and backups remain outside the repository.

## Historical: initial production release

This earlier release deployed the compatible Oskren web/worker alongside the reviewed mainnet vault at [app.oskren.space](https://app.oskren.space). It has been superseded by the final UI release above. Real trading remains disabled pending selection of the owner's test wallet and a funded pilot. No real swap was placed by this release.

- Application release: `20261215T061051Z-3180e04173e7`, source commit `316d740ba653979c2451cb32bca89d9c6935302e`.
- Vault program: `TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`. [Finalized contract evidence and actual deployment costs](strategy-vault-mainnet-deployment-2026-12-15.md).
- Public worker delegate: `5UAhGptDC6GvRWxqzvHaEV3rkpZd3CKQGoeeuYU5Fa5`. Its protected signing file is mounted only into the worker. The deployment/upgrade key remains separate.
- `AUTOMATION_ENABLED=false`; pilot owner allowlist is empty. No legacy plan was converted into delegated trading permission.

### Verified behaviour of the earlier release

Production database restoration and migration passed in an isolated clone, including persistent credential roundtrip and revocation. The release took a fresh quiesced backup, preserved existing account state/plans/runs, and verified matching image configuration and filesystem layers. PostgreSQL, unrelated containers and edge proxy configuration were preserved.

The public health endpoint reports database and worker ready. HTTP checks verified persistent account identity, a 400-day browser cookie, cross-origin mutation rejection and rejection of new Live activation. A clearly labelled Demo buy-once strategy completed exactly one simulated 10-USDC execution through the worker without a browser. This establishes the worker loop; it does not establish real Jupiter trading.

Browser checks loaded Portfolio and Rules, including Buy once / Sell once / DCA, the persistent-strategy empty state and one Connect wallet header action. No site console errors were observed; installed Phantom/Zerion extensions emitted provider-injection collisions. No responsive redesign or viewport checks were performed for this backend/deployment release. [Machine-readable release evidence](verification/production-release-2026-12-15.json) records the checks and remaining limits.

## Small funded pilot still required

The private owner pilot is configured, but its funded test is paused for UI review. Resume it only on the owner's instruction. Recheck wallet balances, the exact prepared allocation and current network costs at that point. The worker delegate requires its own SOL fee balance, separate from owner funds; no executor funding is included in this UI release. The owner's allocation and per-trade limit should both remain capped to the test size.

The owner signs wallet authentication and the explicit vault initialization/funding transaction. The worker can then request only the approved pair and budget without further browser signatures. Verify a real buy, sell/exit, stop, owner revocation and owner withdrawal before expanding access. None of those funded outcomes has been claimed here. External signals and percentage slippage remain worker trust boundaries; see the security review.

## Preserve the signing mount on future operations

The live installation uses both `compose.production.yml` and `compose.automation.yml`. A private `automation.env` supplies only the host signing-file path for Compose interpolation. Keep that variable out of the shared web/worker `runtime.env`; the web service must never receive the signing file or its container path.

For future service operations on this installation, retain both environment files and both Compose files:

```sh
docker compose --env-file runtime.env --env-file automation.env -f compose.production.yml -f compose.automation.yml ps
```

Retain the same inputs for start/update commands. Secrets and backup files are outside the repository. Do not replace the database, proxy or neighboring services as part of an app-only update.
