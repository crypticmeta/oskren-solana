# Strategy vault mainnet deployment — 15 December 2026

The Oskren strategy vault was deployed to Solana mainnet-beta and independently verified through finalized public RPC reads on 15 December 2026. This records the on-chain program deployment only. Application deployment and a funded real Jupiter trade are not established by this record.

| Property                    | Verified value                                                                                                                   |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Program                     | [`TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk) |
| ProgramData                 | `FyF4fmQ8fJx9n9pUxPLdNv2tsMzRSEknrHCA5eWzgsV6`                                                                                   |
| Upgrade authority, retained | `admxw8xxi3TfcA7VnwCGs1ZaH8adXLqPchwiCb22WN6`                                                                                    |
| Deployment slot             | `481713818`                                                                                                                      |
| Source commit               | `b53c35bfb56a60be885c5235b6b038c624a8f9de`                                                                                       |
| Bytecode architecture       | SBPF v3                                                                                                                          |
| Raw ELF                     | 98,048 bytes; SHA-256 `8e03b84d2826ea23fc8125ac70190f1f96122ca7814827c1cd2c97a99d725f79`                                         |
| Padded deployment payload   | 110,480 bytes; SHA-256 `5b52dbfb64d657ed2d0cf67701ddb9a7607fb0761a05f980af209b96432cb570`                                        |

The [deployment transaction](https://explorer.solana.com/tx/5iNfGdYrtAwqoWaLeKymNy8fks5HjG8soA9dHiZVWstYAjMeRFFkRcjnRScQJzfH1iY3woZ9GRaKJgYtZFWPXgyd) finalized successfully. Independent verification at finalized slot `481714152` confirmed executable loader-v3 ownership, the Program → ProgramData link, retained upgrade authority, both bytecode hashes, all-zero trailing padding and the drained temporary buffer. The [public verification record](verification/strategy-vault-mainnet-deployment-2026-12-15.json) includes the initial checks and additional independent review.

## Build and validation

Mainnet rejected the earlier SBPF v0 artifact during deployment simulation. [The current mainnet feature policy disables new v0, v1 and v2 deployments](https://solana.com/news/solana-changelog-december-10-2026). The replacement uses `cargo-build-sbf` 4.6.0, platform tools v1.58 and `--arch v3`; production Rust logic was unchanged. The raw v3 ELF was padded with zeros to reuse the existing 110,480-byte upload buffer. Historical v0 review hashes do not identify this deployed artifact.

All **38 local runtime checks passed** against the exact padded v3 artifact on an isolated Agave 4.5.0 validator. They use actual classic SPL Token CPIs and a test-only router, with signature verification disabled for local simulation. The native-token fixtures now assert the validator's actual rent minimum; a separate check covers permissionless synchronization of excess native reserve followed by owner recovery. These checks do not establish real Jupiter execution or a committed funded trade. See the [defensive review](strategy-vault-security-review-2026-12-15.md) for the unchanged contract trust boundaries and limits.

## Actual payer accounting

| Item                              |         SOL |
| --------------------------------- | ----------: |
| Wallet balance decrease           | 0.286519651 |
| Locked Program + ProgramData rent | 0.285353775 |
| Fees inferred from balance change | 0.001165876 |
| Authorized deployment budget      | 0.350000000 |
| Remaining payer balance           | 0.713481349 |

The payer started with 1.000001 SOL. Accounting assumes no unrelated payer transfers during deployment; the fee figure includes the upload attempts. ProgramData holds **0.284931475 SOL**, potentially refundable by closing the upgradeable program. Its 36-byte Program account holds **0.000422300 SOL**, which remains locked under loader-v3. Transaction fees are not refundable. Closing disables vault operations and must follow withdrawal of supported tokens from every vault. Retaining upgrade authority also preserves the authority's ability to replace custody logic; it remains a material trust boundary.

The compatible application release and unattended Demo check are documented separately in the [production release record](production-release-2026-12-15.md). Funded owner initialization, real Jupiter buy/sell settlement and activation of live automation remain pending.
