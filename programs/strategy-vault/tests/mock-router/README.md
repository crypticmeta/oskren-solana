# Local runtime test router

This fixture is **not Jupiter**. It is loaded at Jupiter's fixed address only inside
the isolated validator created by `../validator-smoke.mjs`. It transfers tokens
through the real classic SPL Token program, allowing the actual vault SBF binary
to test signer privileges, exact settlement and rejected-settlement rollback.
Never deploy this fixture to a public cluster or configure a production worker to
use it. No production dependency references this crate.

From the repository root, build both SBF artifacts before running the suite:

```sh
RUSTUP_TOOLCHAIN=1.98.1 cargo build-sbf --manifest-path programs/strategy-vault/Cargo.toml --sbf-out-dir programs/strategy-vault/target/deploy
RUSTUP_TOOLCHAIN=1.98.1 cargo build-sbf --manifest-path programs/strategy-vault/tests/mock-router/Cargo.toml --sbf-out-dir programs/strategy-vault/target/test-router
node --import tsx programs/strategy-vault/tests/validator-smoke.mjs
```

The suite uses public fixture identities and `sigVerify:false` simulations. It
does not create private keys, send transactions, or contact a public cluster. It
tests instruction signer requirements but not cryptographic signature validity.
Success snapshots assert changed balances and policy counters. Deliberately
failed post-CPI settlements assert identical runtime pre/post token-balance
metadata; failed RPC account snapshots can be null. These are local simulated
runtime checks, not evidence of a committed transaction or real Jupiter routing.

The summary is written to the ignored `programs/strategy-vault/target/runtime-audit-report.json`
and records the tested vault binary hash. `VAULT_TEST_RPC_PORT` selects another
local RPC port when needed.
