# Strategy vault engineering security review

Reviewed on 14 December 2026 against baseline commit `5f5a38889f7f2ff9eacaf2c2b9f0cb7e92038c57`. Fixes are on `codex/vault-audit`. This is an engineering review with adversarial tests, not an independent third-party audit or certification. The program is not deployed; no funded mainnet swap is claimed. This task did not change production or move funds.

## Scope and method

Reviewed the Rust program, TypeScript ABI/builders, owner approvals and recovery, delegated execution, transaction persistence and the equivalent legacy wallet-approved submission boundary. Separate review passes examined on-chain custody, client/execution behavior and test adequacy. Checks covered owner/delegate authorization, canonical accounts, CPI privileges, malformed/aliased accounts, spending limits, arithmetic, nonce/deadline behavior, settlement, withdrawals and recovery after configuration changes.

The final vault binary is **110,480 bytes**, SHA256:

`8593f973bec8092be4d0046e6967be493eda3c1323c0f5bac709ecfef50b2780`

Policy layout and instruction ABI remain v1; the state size is still 306 bytes.

## Fixed findings

### F01 — High: executable signed bytes reached RPC before the outbox committed

The delegated worker signed a transaction and submitted it to `simulateTransaction` before saving the execution attempt. An RPC receiving those executable bytes could broadcast them. A crash, expired lease or failed database commit could then leave the application without the transaction signature needed to reconcile the fill. A repeating strategy could retry with a later vault nonce and execute an extra installment within its cumulative allowance. The legacy wallet-approved flow exposed the owner's signed bytes at the same boundary.

Fee checks and simulation now use unsigned transaction bytes. The worker signs only after those checks finish, then persists the signed attempt before broadcasting. The legacy flow verifies the owner's signature locally, simulates only the original unsigned quote, and commits the signed outbox before delivery. Signed provider quotes are rejected before RPC simulation.

Regression checks inspect the simulation signatures, prevent signing after failed remote validation, verify persistence before the first delivery, and confirm failed preflight never exposes the owner's executable bytes. Changed files: `src/server/automation-execution.ts`, `src/server/live.ts` and their integration tests.

### F02 — Medium: legitimate receiving-account permissions blocked withdrawal

The program applied exclusive vault-custody checks to the owner's receiving token account. A canonical owner ATA with an existing delegate or external close authority was rejected, although SPL Token permits receiving tokens into it. An owner may not be able to remove an external close authority, blocking recovery through that ATA.

Receiving-account validation now permits those existing authorities. It still requires the owner's canonical address, correct mint, classic Token program, matching token owner and initialized state. Vault sources and swap accounts retain the strict prohibition on delegates/close authorities. Existing recipient authorities are preserved; the owner remains responsible for permissions already granted over that receiving account.

Rust host tests and actual local SBF/Token CPI simulations cover the original failure, successful recovery after the fix, and rejection of foreign owners/mints/addresses/programs or frozen recipients. Changed file: `programs/strategy-vault/src/lib.rs`.

### F03 — Medium: owner recovery depended on current trading configuration

The app derived withdrawal/revocation identity from the current global program setting and current token-catalog eligibility. A program-setting change, token delisting or missing executor configuration could hide an already funded vault from its owner.

Recovery now discovers saved initialization addresses, validates the actual on-chain owner/strategy/PDA/bump/canonical token accounts, and uses the vault's original program. It does not require executor configuration, trading enablement, pilot access or catalog eligibility. Multiple initialized historical vaults fail explicitly for direct on-chain recovery rather than selecting one silently. Tests cover rotated/unset configuration, a removed catalog asset, frozen/revoked/expired permissions, forged identity and ambiguity.

### F04 — Assurance gap: runtime coverage previously exercised only initialization

Host tests emulated Jupiter by mutating account data; they could not establish real runtime CPI privilege enforcement or rollback. The prior validator check simulated only initialization.

The expanded suite loads the actual vault SBF and a clearly labelled test-only router at Jupiter's address in an isolated local validator. It exercises real classic SPL Token CPIs. **32 runtime checks pass**, including buys/sells, sequential nonce accounting, owner withdrawals, freeze/revoke/expiry, caps/rate floors, WSOL conservation, signer/account restrictions and two deliberately invalid settlements after successful Token CPIs. Failed simulations report identical pre/post token balances; failed account snapshots are null. These are local simulated runtime results, not committed transactions or real Jupiter routing.

## Remaining trust boundaries and limitations

- The worker evaluates external signals, schedules, DCA intervals, source freshness, percentage slippage and fee caps. The program does not prove those off-chain decisions. Optional fixed rate floors can be zero; a compromised delegate could trade prematurely or at poor prices within the signed pair and allocation. No oracle is integrated.
- A buy policy permits selling the selected tokens held in that vault for exits, including tokens deposited later; it does not prove those tokens were acquired by that strategy's buys. It grants no permission over the owner's other wallet accounts.
- Vault policies cannot be edited in v1, but an upgrade authority can replace program code if the deployed program remains upgradeable. Upgrade governance must be chosen separately from individual vault ownership.
- Issuer freeze controls can prevent token transfers; classic SPL support does not remove issuer risk. Token-2022 remains unsupported.
- V1 has no account-close operation to reclaim policy/ATA rent. Direct owner withdrawal and revocation remain available through the program independently of the app, subject to the chain/token program and issuer controls.
- No additional direct custody or spending-limit bypass was found in the reviewed scope. This is not a guarantee of absence of vulnerabilities. Real Jupiter CPI routing, committed funded execution and an independent review remain unverified.

## Validation

- 20 Rust host tests passed; Rust formatting passed.
- 32 isolated local SBF runtime cases passed against the binary hash above. Local simulations disable signature verification and do not send transactions; cryptographic owner-signature checks are exercised separately in the application tests.
- TypeScript and the production Next.js build passed.
- Cargo advisory scan covered 182 locked dependencies: zero known vulnerability advisories, one informational unmaintained warning for transitive `bincode 1.3.3` (`RUSTSEC-2025-0141`). This dependency participates in the supported Solana System instruction ABI; substituting a codec without ABI verification would be unsafe.
- All **730 app tests in 58 files passed** with `npm test -- --maxWorkers=1` (103.44 seconds). Default parallel runs and a four-worker run each hit the existing 15-second timeout in the 501-workspace scheduling case; it passed alone in 5.47 seconds for the file. Worker/database/scheduling source was unchanged. Read-only diagnosis observed shared PostgreSQL WAL I/O waits and no deadlocks. The default parallel command is not reported as passing.
- `git diff --check` passed. No production services, operator wallets, public-cluster deployments or funds were changed.

The machine-readable [verification and cost snapshot](verification/strategy-vault-audit-2026-12-14.json) records the tested artifact, runtime cases, advisory result and public RPC observations. Raw local evidence and a repeatable cost calculator are retained under `/home/crypticmeta/.codex/artifacts/oskren-vault-audit-2026-12-14/`.

## Deployment cost

Checked at **14 December 2026, 23:15 IST** (17:45 UTC), using the final binary, finalized public mainnet RPC rent queries, unsigned fee queries and the installed Agave CLI **3.1.14** deployment mechanics. CoinGecko returned SOL **$57.01 / ₹5,254.33**, updated at 17:45:23 UTC. Price conversions are a snapshot.

| Component | SOL |
| --- | ---: |
| Program account + ProgramData rent deposit | 0.285353775 |
| Base transaction fees, payer also upgrade authority | 0.000570 |
| Base transaction fees, separate upgrade authority | 0.001235 |
| Minimum fresh deployment funding, before priority fees/retries | **0.285923775–0.286588775** |
| Practical deployment payer balance | **0.35** |

The practical balance is approximately **$19.95 / ₹1,839**. Unused balance stays in the payer wallet. Rent is locked account funding rather than a transaction fee. Closing an upgradeable program refunds its **ProgramData rent (0.284931475 SOL)**, less the closing fee, while its **36-byte Program account rent (0.0004223 SOL)** remains locked under loader-v3. Transaction fees are not refunded. Retaining the upgrade authority is required; an immutable program cannot be closed. Withdraw every strategy vault’s tokens before closing: closure disables the code required for their withdrawals, and the same program ID cannot be redeployed. The temporary buffer reuses the ProgramData rent, so funding is not doubled.

CLI3.1.14 defaults maximum program length to the actual binary size. With no explicit priority-price flag, the same payer/authority case uses 110 write transactions plus create/finalize; separate payer/authority uses 121 writes plus create/finalize. Explicit priority settings change the message/chunk size and add fees. Failed or re-signed attempts can add fees.

One strategy vault plus its two classic token accounts adds **0.0026265 SOL** in rent, about **$0.15 / ₹13.80**. Creating a missing owner destination ATA adds another **0.000754475 SOL**. Normal transaction fees and future trading fees are additional.

For a small real test, a provisional allocation is **0.35 SOL deployment + 0.01 SOL executor fee balance + 0.005 SOL owner fees/rent + 10 USDC trade allocation**: **0.365 SOL + 10 USDC**, about **$30.81** at the snapshot. Fee reserves and trading capital are working balances, not deployment expenses. Existing hosting/provider subscriptions and any separately commissioned external audit are excluded. No operational wallets have been provisioned or funding requested by this review; automated tests use isolated test credentials.

Sources: [Agave CLI deployment](https://github.com/anza-xyz/agave/blob/v3.1.14/cli/src/program.rs), [compute-budget insertion](https://github.com/anza-xyz/agave/blob/v3.1.14/cli/src/compute_budget.rs#L137-L159), [buffer rent reuse](https://github.com/anza-xyz/agave/blob/v3.1.14/programs/bpf_loader/src/lib.rs#L575-L591), [Solana fees](https://solana.com/developers/docs/core/fees), [Solana program deployment](https://solana.com/developers/docs/core/programs/program-deployment), [public CoinGecko price query](https://api.coingecko.com/api/v3/simple/price?ids=solana&vs_currencies=usd,inr&include_last_updated_at=true).

Closure detail verified on 15 December 2026: [loader-v3 Close](https://github.com/anza-xyz/agave/blob/v3.1.14/programs/bpf_loader/src/lib.rs#L960-L1060), [refund helper](https://github.com/anza-xyz/agave/blob/v3.1.14/programs/bpf_loader/src/lib.rs#L1422-L1445), and [irreversible-close warning](https://github.com/anza-xyz/agave/blob/v3.1.14/cli/src/program.rs#L85-L88). This corrects the earlier shorthand that treated both program accounts’ rent as reclaimable.
