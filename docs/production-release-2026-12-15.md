# Production release — 15 December 2026

The reviewed vault is deployed to mainnet, and the compatible Oskren web/worker release is running at [app.oskren.space](https://app.oskren.space). Real trading remains disabled pending selection of the owner's test wallet and a funded pilot. No real swap was placed by this release.

- Application release: `20261215T061051Z-3180e04173e7`, source commit `316d740ba653979c2451cb32bca89d9c6935302e`.
- Vault program: `TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`. [Finalized contract evidence and actual deployment costs](strategy-vault-mainnet-deployment-2026-12-15.md).
- Public worker delegate: `5UAhGptDC6GvRWxqzvHaEV3rkpZd3CKQGoeeuYU5Fa5`. Its protected signing file is mounted only into the worker. The deployment/upgrade key remains separate.
- `AUTOMATION_ENABLED=false`; pilot owner allowlist is empty. No legacy plan was converted into delegated trading permission.

## Verified behaviour

Production database restoration and migration passed in an isolated clone, including persistent credential roundtrip and revocation. The release took a fresh quiesced backup, preserved existing account state/plans/runs, and verified matching image configuration and filesystem layers. PostgreSQL, unrelated containers and edge proxy configuration were preserved.

The public health endpoint reports database and worker ready. HTTP checks verified persistent account identity, a 400-day browser cookie, cross-origin mutation rejection and rejection of new Live activation. A clearly labelled Demo buy-once strategy completed exactly one simulated 10-USDC execution through the worker without a browser. This establishes the worker loop; it does not establish real Jupiter trading.

Browser checks loaded Portfolio and Rules, including Buy once / Sell once / DCA, the persistent-strategy empty state and one Connect wallet header action. No site console errors were observed; installed Phantom/Zerion extensions emitted provider-injection collisions. No responsive redesign or viewport checks were performed for this backend/deployment release. [Machine-readable release evidence](verification/production-release-2026-12-15.json) records the checks and remaining limits.

## Small funded pilot still required

Select the exact public owner wallet before enabling its pilot access. For a buy-once test, a practical starting allocation is 10 mainnet USDC plus about 0.01 SOL in that wallet for initialization rent and network fees. The worker delegate needs its own SOL fee balance; 0.01 SOL is a small initial fee allowance, not a guaranteed cost. The owner's allocation and per-trade limit should both be capped to the test size.

The owner signs wallet authentication and the explicit vault initialization/funding transaction. The worker can then request only the approved pair and budget without further browser signatures. Verify a real buy, sell/exit, stop, owner revocation and owner withdrawal before expanding access. None of those funded outcomes has been claimed here. External signals and percentage slippage remain worker trust boundaries; see the security review.

## Preserve the signing mount on future operations

The live installation uses both `compose.production.yml` and `compose.automation.yml`. A private `automation.env` supplies only the host signing-file path for Compose interpolation. Keep that variable out of the shared web/worker `runtime.env`; the web service must never receive the signing file or its container path.

For future service operations on this installation, retain both environment files and both Compose files:

```sh
cd /opt/oskren-exit
docker compose --env-file runtime.env --env-file automation.env -f compose.production.yml -f compose.automation.yml ps
```

Retain the same inputs for start/update commands. Secrets and backup files are outside the repository. Do not replace the database, proxy or neighboring services as part of an app-only update.
