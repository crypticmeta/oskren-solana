# Unattended automation verification

Scope: local implementation in this checkout. No public deployment, owner wallet signing, real trading, or real-fund transfer was performed. Live automation remains disabled by default.

Final checks passed: 685 application tests across 57 files, TypeScript, production build, 14 Rust tests, 8 ABI tests (included in the application count), SBF compilation and local-validator initialization simulation. The browser pass covered 18 route/viewport/theme combinations plus separate dashboard and shared-graph checks.

Release preflight on 14 December: 716 application tests across 58 files and TypeScript passed after adding fail-closed safety-control data handling, dust-prefunded PDA initialisation recovery and a private owner allowlist. The Rust binary is unchanged. This engineering review is not a formal audit or evidence of a funded Jupiter CPI swap.

## Behaviour exercised

- A real worker child process operated against an isolated PostgreSQL schema after all browser credentials were revoked and the legacy session timestamp had passed. It simulated a single buy and a DCA installment, survived restart without duplicating either, executed the next eligible installment once, and respected stop across another restart. Assertions require evaluation progress, so an independent heartbeat cannot make a stalled worker pass. All child workers exited and the test schema was removed.
- Database integration covers account recovery, wallet switching, credential rotation/revocation, duplicate historical-owner quarantine, overlapping Demo budgets, persistent price baselines, confirmed-ledger P&L, lifecycle priority, missing data, owned-object access and immutable funded permissions.
- Executor tests intercept provider/RPC boundaries. They cover bad routes/networks, price-impact ratio units, private-key/public-delegate separation, signed-byte persistence, same-byte retry after uncertainty, finalized nonce/slot nonexecution proof, fenced stale workers, bounded fresh-route retry, attempt history, owner revocation and withdrawal independence.
- Portfolio guards cover active and acquired Demo positions, pending intents, first wallet verification, delayed import races, independent Live vault state and dynamic asset rehydration.
- Trigger tests cover single trades, optional DCA, finite repetition, budgets, unknown Boolean results, threshold transitions, sustained conditions, cooldowns, skipped missed slots and a worker outage resetting sustained/edge continuity.

## Browser review

The new Rules, Plans and Activity surfaces were checked in 18 loaded combinations: 390, 768 and 1440 CSS pixels, each in light and dark themes. The review found no document overflow, one main page heading and one shared Connect wallet control per surface. Actual interaction checks saved and edited explicitly labelled Demo records, verified reload persistence and precise token quantities, configured AND/OR and lifecycle conditions, exercised validation recovery and keyboard focus, and armed/paused/resumed/stopped Demo monitoring.

Tablet save-row overflow and a stale editing notice were corrected and rechecked. Separate root checks exercised the portfolio strategy summary and existing sample/shared graph links. Shared graph selection remains latched after the graph consumes its URL hash. Installed wallet extensions emitted unrelated console errors during the independent browser pass; no application-origin errors were observed.

## Solana program and provider boundary

- Rust host tests exercise owner authority, immutable policies, caps, nonce/expiry, destination restrictions and settlement through an explicitly emulated Jupiter CPI.
- The SBF binary was built and loaded into an isolated local validator. An unsigned, side-effect-free initialization simulation exercised actual System CPI, consumed 13,244 compute units and decoded the expected policy through the TypeScript ABI. The validator exited cleanly. This did not execute a real Jupiter route.
- Read-only requests to Jupiter's current `/swap/v2/build` returned both `route_v2` and `shared_accounts_route_v2`. Their discriminators match the allowlisted Anchor instruction names. Exact-out, token-ledger and unrelated instructions remain rejected.
- A current USDC→JUP quote, using newly generated unfunded public identities and a PDA taker, assembled through the vault instruction builder and lookup-table transaction compiler into a 605-byte unsigned v0 transaction including the compute-budget instruction. Its quoted price-impact ratio was approximately 0.002043 (0.2043%). No transaction was signed or submitted. This establishes route construction compatibility, not funded execution.

Verified SBF artifact: `programs/strategy-vault/target/deploy/oskren_strategy_vault.so`.

SHA-256: `ff5fca08a41789ec2032b726e50cb30b66bc122a7f827548ce208be48a6eb2da`.

## Remaining live release work

The program has no configured/deployed mainnet address in this change. Deployment and upgrade authority must be chosen, the operator delegate must be configured and funded for network fees, and an owner must authorise/fund a small strategy. A funded buy, sell, stop, revoke and withdrawal flow against Jupiter remains unverified. Independent smart-contract security review has not been completed. Percentage slippage and external signal predicates remain backend trust boundaries; the on-chain program enforces the documented custody and spending constraints.
