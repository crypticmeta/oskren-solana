# Strategy vault defensive security review — 15 December 2026

This is a fresh review of the user-owned Oskren contract at `programs/strategy-vault/src/lib.rs` and its TypeScript transaction boundary, starting from commit `abf3582`. The prior fixes remain in place. No new confirmed on-chain custody or spending-limit bypass was found in the completed review. This statement is scoped to the inspections and tests below; it is not a vulnerability-free guarantee or an independent third-party certification.

The review changed tests and documentation only. The production Rust section is byte-for-byte unchanged, and rebuilding produces the same **110,480-byte** SBF artifact:

`8593f973bec8092be4d0046e6967be493eda3c1323c0f5bac709ecfef50b2780`

## Completed review

Two separate source-review passes checked the state/lifecycle rules and per-instruction security contracts, alongside the main review. They did not rely on the previous report as evidence of correctness.

| Boundary            | Reviewed rule and evidence                                                                                                                                                                                                                         |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Initialization      | Owner signature, writable payer/state, canonical PDA/bump, classic initialized mint, executable System program, valid permissions/caps/expiry; System CPI and dust-funded initialization run in the local runtime.                                 |
| Policy identity     | Exact state layout and version, program ownership, owner/strategy seeds and canonical token accounts; initialized state cannot pass the empty System-account initialization path.                                                                  |
| Delegated authority | Delegate signature, direction permission, freeze/revoke/expiry, nonce and short transaction deadline are required. Only the vault PDA signs the inner route.                                                                                       |
| Route boundary      | Jupiter program ID is pinned; route families, account/data counts and forwarded privileges are constrained; the vault is read-only inside CPI, owner/delegate cannot be writable, and other writable vault-controlled token accounts are excluded. |
| Settlement          | Exact net input debit, minimum net output, retained token owner/state, exclusive vault authority and lamport/native-reserve conservation are checked before spending and nonce advance.                                                            |
| Owner recovery      | Canonical owner destinations, valid receiving-account authority, direct owner signature, and recovery after permission revocation are covered. App recovery is independent of current trading configuration.                                       |
| Arithmetic          | Buy/sell caps and cumulative limits are checked against widened reference arithmetic; fixed-rate acceptance is compared with an independent integer cross-product inequality.                                                                      |
| Submission          | Focused application tests revalidate unsigned simulation, owner-signature binding, durable signed delivery and reconciliation behavior.                                                                                                            |

The runtime assumptions were checked against [Solana CPI privilege and reentrancy rules](https://solana.com/developers/docs/core/cpi) and [PDA derivation/signing rules](https://solana.com/developers/docs/core/pda). These specifications do not replace the implementation tests.

## New checks and results

- **22 Rust host tests passed.** Two new reference-property tests perform **45,488 comparisons** across both trade directions: 20,686 fixed-rate cases and 24,802 budget/cap cases. They include zero, boundary and near-`u64::MAX` values, plus deterministic generated values. The rate reference compares cross-products instead of reproducing ceiling division; the budget reference uses widened addition instead of the production checked-add implementation.
- **37 isolated local runtime checks passed** against the SBF hash above. Five new checks cover existing-vault initialization rejection, same-owner vault budget/nonce isolation, freeze preserving all other policy bytes, freeze/unfreeze/withdraw preserving policy bytes, and ordinary WSOL donation → permissionless SyncNative → owner recovery.
- **57 focused application/ABI tests passed** in three files: `vault-protocol`, `server.automation-execution`, and `server.live`. These exercise the contract integration and the previously fixed signed-transaction persistence boundary.
- **Cargo advisory scan:** zero known vulnerabilities in the locked dependency set; one informational unmaintained warning for transitive `bincode 1.3.3`. No dependency version was changed without ABI verification.
- **Clippy completed** with three pre-existing style warnings: argument count, manual ceiling division and manual range containment. No production refactor was made solely to silence these warnings.
- **SBF rebuild and formatting/diff checks passed.** The build emits the existing LTO/syscall-name warnings. The actual local validator successfully loads and executes the exact recorded artifact; this is not a separate mainnet feature-compatibility verification.

The [machine-readable evidence](verification/strategy-vault-security-review-2026-12-15.json) records the binary, source-section hash, check counts and limits. Raw dependency evidence is retained locally under `/home/crypticmeta/.codex/artifacts/oskren-vault-review-2026-12-15/`.

## Material remaining risks

1. **Privileged executor risk:** the worker decides external signals, schedules, source freshness, percentage slippage and fee caps. The on-chain definition hash does not prove those decisions. Fixed rate floors can be zero. A compromised worker can therefore make economically adverse or premature trades within the owner-approved pair and allocation. This is an explicit trust boundary, not protection against worker compromise.
2. **Upgrade governance risk:** retaining upgrade authority preserves the ability to update or close the shared program, but that authority can also replace its custody logic. Removing the authority permanently removes both future upgrades and program closure. Governance and key custody remain deployment decisions.
3. **Asset and recovery limits:** classic mint issuer controls may block transfers. Token-2022 is unsupported. V1 has no recovery instruction for unrelated token deposits, native SOL sent directly to the policy PDA, or account rent. Program closure must follow withdrawal of every vault's supported tokens.
4. **Integration gap:** real Jupiter routing, a committed funded transaction and public-cluster execution remain unverified. The test router is intentionally not Jupiter. Local simulations disable cryptographic signature verification; application tests exercise signature verification separately. Failed simulation account snapshots are null, so they do not directly expose rolled-back policy bytes or establish committed-transaction rollback.

The prior three fixes are documented in the [14 December review](strategy-vault-audit-2026-12-14.md). No additional production-code fix was justified by a confirmed finding in this pass. No operator keys were accessed, no transaction was sent, and no production service or funds were changed.

## Tooling limitation

Automatic safety review blocked one delegated attack-simulation task, stating possible cybersecurity risk. No result is claimed from that task. The completed work consists of defensive source inspection, validation of security rules, reference-property checks and isolated local runtime regression tests; it does not represent a completed offensive exploit assessment.

## SBPF v3 deployment follow-up

The hashes and 37-case runtime result above describe the original SBPF v0 review artifact. Mainnet's current feature set requires SBPF v3 for new program deployments. Rebuilding the same production Rust with cargo-build-sbf 4.6.0 and platform tools v1.58 produces a 98,048-byte v3 ELF (`8e03b84d2826ea23fc8125ac70190f1f96122ca7814827c1cd2c97a99d725f79`). The deployment file appends zero padding to reuse the already funded 110,480-byte buffer; its SHA-256 is `5b52dbfb64d657ed2d0cf67701ddb9a7607fb0761a05f980af209b96432cb570`.

All **38 local runtime checks passed** using Agave 4.5.0 against that exact padded file. The newer SPL Token implementation recalculates wrapped SOL reserve from current rent during `SyncNative`. An outdated fixture assumed a 5,000,000-lamport reserve. The ordinary fixture now asserts the validator's actual rent, and a separate over-reserved fixture verifies that the owner can recover the additional wrapped SOL. No production contract logic changed. [V3 machine-readable evidence](verification/strategy-vault-sbpf-v3-2026-12-15.json) records the artifact and runtime results. The mock-router and unsigned-simulation limits still apply.
