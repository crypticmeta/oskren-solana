# Oskren strategy vault v1

This program gives a delegated worker bounded trading authority over a separate per-strategy vault. It does not give the worker authority over the owner's wallet or permission to withdraw the vault's assets. It has no default time expiry. This source and local validation are not a security audit or evidence of a funded mainnet swap.

## Supported custody and execution

- One mainnet USDC / classic SPL-token pair per strategy. Wrapped SOL is supported as a classic token with native-reserve conservation; unwrapping is an owner action outside the swap route.
- The PDA is derived from `[b"strategy", owner32, uuid16]` under the configured program address. The verified mainnet program is [`TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk); see the [15 December deployment record](../../docs/strategy-vault-mainnet-deployment-2026-12-15.md).
- Each token stays in its canonical vault ATA. The owner funds those ATAs after or alongside initialization. Empty ATAs must be created separately, for example through the Associated Token program's idempotent creation instruction.
- The delegate can invoke only the allowlisted Jupiter V6 `route`, `shared_accounts_route`, `route_v2` and `shared_accounts_route_v2` exact-input instructions. Token-2022 writable accounts and other writable token accounts controlled or delegated to the vault are rejected.
- Both cumulative budgets and per-trade input caps use atomic token units. Selling never replenishes the cumulative buy allowance. Nonces advance after verified settlement, and every trade has a bounded slot deadline.
- The vault checks exact net input debit, minimum net output credit, immutable mint/authority, canonical destination and rent/lamport conservation after CPI. A failed check reverts the complete transaction in the Solana runtime.
- The owner can freeze, irreversibly revoke and withdraw directly through the program. These operations do not depend on the Oskren server being available. Revocation does not block owner withdrawals.
- Policies are immutable. A definition revision that changes the approved policy requires a new strategy vault and owner signature. Closing the policy/ATA accounts to reclaim rent is outside v1.

Market predicates, source freshness, quotes and percentage slippage are evaluated by the backend. The on-chain policy hash binds the signed strategy definition, but does not prove that an external market predicate is true. Optional fixed output/input floors, scaled by 1e9 in atomic units, can be owner-approved on-chain; zero disables each fixed floor. No oracle is integrated in this version.

## ABI

The TypeScript implementation is [`src/server/vault-protocol.ts`](../../src/server/vault-protocol.ts). Both implementations verify the shared public test fixture in `fixtures/`.

State is exactly 306 bytes. Magic/version is `OSKRVLT1` (8 bytes); bump is at offset8; permissions/status flags at9; UUID16 at10; owner32 at26; delegate32 at58; asset mint32 at90; USDC ATA32 at122; asset ATA32 at154; SHA256 policy hash32 at186. The following u64 values are little-endian: buy budget218, buy spent226, maximum buy input234, sell budget242, sell spent250, maximum sell input258, optional Unix expiry266 (`0` means none), next nonce274, minimum buy rate282, minimum sell rate290, last execution slot298. Flags are buy1, sell2, frozen4, revoked8.

Instructions:

| Opcode       | Payload after opcode                                                                                                                                                                                                 | Accounts in order                                                                                               |
| ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------- |
| 0 initialize | UUID16, delegate32, asset mint32, policy hash32, permissions u8, seven u64 values: buy budget, max buy, sell budget, max sell, expiry, min buy rate, min sell rate                                                   | owner writable signer; vault writable; asset mint readonly; System program                                      |
| 1 trade      | direction u8 (`0` buy, `1` sell), input amount u64, min output u64, nonce u64, valid-until slot u64, route account count u16, one flags byte per route account (write1, signer2), route data length u16, route bytes | delegate signer; vault writable; USDC ATA writable; asset ATA writable; Jupiter program; ordered route accounts |
| 2 freeze     | boolean u8                                                                                                                                                                                                           | owner signer; vault writable                                                                                    |
| 3 revoke     | none                                                                                                                                                                                                                 | owner signer; vault writable                                                                                    |
| 4 withdraw   | asset selector u8 (`0` USDC, `1` traded asset), amount u64                                                                                                                                                           | owner signer; vault readonly; source vault ATA writable; owner's canonical ATA writable; classic Token program  |

The PDA signer bit belongs only to the inner Jupiter CPI. The outer transaction is signed by the delegate. The vault policy account is forwarded readonly into the route even though it is writable for this program's post-settlement accounting. The client preserves requested CPI privileges explicitly rather than inferring them from transaction-wide account privileges.

## Validation

Run from the repository root:

```sh
cargo +1.98.1 test --manifest-path programs/strategy-vault/Cargo.toml --lib
RUSTUP_TOOLCHAIN=1.98.1 programs/strategy-vault/build.sh
RUSTUP_TOOLCHAIN=1.98.1 cargo-build-sbf --arch v3 --tools-version v1.58 --manifest-path programs/strategy-vault/tests/mock-router/Cargo.toml --sbf-out-dir programs/strategy-vault/target/test-router
npx vitest run tests/vault-protocol.test.ts
node --import tsx programs/strategy-vault/tests/validator-smoke.mjs
```

Use `cargo-build-sbf` 4.2.0 or newer (deployment uses 4.6.0), platform tools v1.58, and a current Agave CLI/validator. `OSKREN_CARGO_BUILD_SBF` may select an isolated builder binary. [Mainnet now requires SBPF v3 for new deployments](https://solana.com/news/solana-changelog-december-10-2026); the build script pins that target. The older v0 test artifacts in the review records are not mainnet deployment artifacts. [Official migration requirements](https://github.com/anza-xyz/cargo-build-sbf#sbfpv3-migration) describe the compiler and static-syscall requirements.

`Cargo.lock` pins dependencies. The host Rust suite covers policy/nonce/expiry enforcement, entrypoint validation, owner controls, and pre/post settlement through an explicitly emulated Jupiter CPI. The local runtime suite loads the actual vault SBF binary and a [test-only router](tests/mock-router/README.md) into an isolated temporary validator. It uses real classic SPL Token CPIs to simulate buys, sells, owner withdrawals, controls, native-reserve conservation and rejected-settlement rollback. The router is not Jupiter; no real Jupiter route is executed. Signature verification is disabled only in these local simulations; no private keys or public-cluster transactions are used. `VAULT_TEST_RPC_PORT` can select another local port.

The [14 December 2026 engineering review](../../docs/strategy-vault-audit-2026-12-14.md) records fixes, remaining trust boundaries, the tested binary hash, validation evidence and a current deployment-cost estimate. This review is not an independent third-party security audit.

The [15 December defensive security review](../../docs/strategy-vault-security-review-2026-12-15.md) adds independent arithmetic-reference checks and lifecycle/isolation runtime regressions, records remaining risks, and distinguishes completed defensive checks from unperformed exploit and mainnet integration work.

Build artifacts and auto-generated deployment keypairs remain under ignored `target/`; never copy them into source or logs. Mainnet deployment is verified, with upgrade authority retained. The exact deployed v3 artifact passed 38 local runtime checks. Independent security review and separately authorized funded end-to-end Jupiter validation remain release requirements; program deployment does not establish application deployment or live trading.

References checked during implementation: [Solana CPI](https://solana.com/developers/docs/core/cpi), [Jupiter raw swap build](https://developers.jup.ag/docs/swap/build), and the [official Jupiter CPI IDL](https://github.com/jup-ag/jupiter-cpi/blob/main/idl.json). The archived IDL was used to confirm existing route discriminators; runtime quotes/instructions must still be checked against the maintained Build API.

Current V2 discriminators were also checked against [Solana Foundation's Jupiter V6 IDL](https://github.com/solana-foundation/surfpool/blob/main/crates/core/src/scenarios/protocols/jupiter/v6/idl.json), Anchor name hashes and a read-only Jupiter Build response (route_v2). No quoted transaction was signed or submitted.
