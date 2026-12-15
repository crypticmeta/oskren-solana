# Local application, real mainnet CARS Buy — 16 December 2026

A wallet-approved plan in the localhost application completed a real delegated vault purchase on **Solana mainnet-beta**. The persistent local worker spent **10 USDC** and the trading vault received **61.029093 Rip Cars (CARS)**. Independent read-only RPC verification found the transaction successful and finalized.

[Open the finalized transaction in Solana Explorer](https://explorer.solana.com/tx/2xacTrj2S9H1kLUA7frgoHJbFceRXYnLiR6gAP83ig2MyL9a7BpetyAbKvivGGGfSitLMEJW6buME8SDpgCdmWp7).

| Property              | Verified value                                                                                                                   |
| --------------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| Rule                  | SOL ≥ $50 → Buy CARS with 10 USDC                                                                                                |
| Transaction signature | `2xacTrj2S9H1kLUA7frgoHJbFceRXYnLiR6gAP83ig2MyL9a7BpetyAbKvivGGGfSitLMEJW6buME8SDpgCdmWp7`                                       |
| Network               | Solana mainnet-beta                                                                                                              |
| Status                | Finalized, no chain error                                                                                                        |
| Slot                  | `481910051`                                                                                                                      |
| Transaction time      | 15 December 2026, 18:39:56 UTC / 16 December, 00:09:56 IST                                                                       |
| Verification time     | 15 December 2026, 18:42:18 UTC / 16 December, 00:12:18 IST                                                                       |
| Vault USDC change     | `10000000` → `0` atomic units: −10 USDC                                                                                          |
| Vault CARS change     | `0` → `61029093` atomic units: +61.029093 CARS                                                                                   |
| Execution network fee | `5000` lamports: 0.000005 SOL                                                                                                    |
| CARS mint             | `CARSsxWPkpQWvfyRBwfGMGvysJBHdHGfE46X5MNgmeta`                                                                                   |
| Vault program         | [`TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk`](https://explorer.solana.com/address/TY7pSVTYBxEQVL4PzYB6eNbUzGF9QWg4F7jbEPAbUEk) |

The verification checked the mainnet genesis, finalized status, absence of a chain error, expected execution fee payer, vault program invocation and ownership, approved owner/delegate relationship, correct asset mint, exact 10 USDC vault debit and positive CARS vault credit. The verification itself only read RPC data; it neither signed nor broadcast a transaction.

## Observed application flow

The owner approved initial plan funding. The server durably accepted the signed funding request, the worker reconciled funding and vault permissions, and the strategy began running. The worker then executed the matching Buy without another owner trade signature. Activity reported the confirmed vault Buy and its signature; Plans reported **Completed**.

The reserve UI showed:

| Execution credit      |      SOL |
| --------------------- | -------: |
| Initial reserve       |    0.001 |
| Spent on network fees | 0.000005 |
| Remaining reserve     | 0.000995 |

The execution fee above is for this trade. Initial funding network fees and account rent are separate; it is not a total activation-cost claim. Remaining SOL is refundable under the plan's terminal-state and pending-cost checks. **No real refund was performed or verified.**

## Source and deployment boundary

This was a **local web application and persistent worker connected to mainnet**, using actual wallet approval and real funds. It was not a mock provider, simulated trade or production-origin signing test. The last recorded hosted application source was `4b245838f3e70d9272e685e64f858243fc256fd8`. Newer local changes, including unsigned-review editing and signing recovery, remained pending release at this handoff. The existing mainnet vault program was unchanged.

In the local source, preparing an unsigned graph review does not reserve the portfolio or lock the Draft. Closing or declining it leaves the Draft editable. A complete exact signed funding batch binds the reviewed revision and allocation when durably staged. Stale reviews cannot activate an edited draft, while submitted and uncertain funding records remain available for reconciliation and recovery.

The focused graph/edit suites passed **51 tests across three files** after that change. These checks supplement the funded Buy; neither proves every wallet, recovery path or future release.

## Screenshots and video

- [Current graph](../screenshots/current-graph.jpg)
- [Compact activation review](../screenshots/current-activation.jpg)
- [Actual confirmed Activity](../screenshots/current-activity.jpg)
- [Actual remaining reserve](../screenshots/current-reserve.jpg)

Graph and review screenshots were captured from an **unactivated copy** for a clean product presentation after the trade. They do not depict another successful funding approval. Activity, completed-plan and reserve captures show the actual result. The short edited video is prepared locally, includes the genuine confirmed transaction and CoinGecko credit, and has no public link yet. Publication and submission remain pending.

## What this does not establish

This single Buy is not a profitability result, independent contract audit or general safety certification. It does not validate funded Sell, DCA cycles, real refunds, every token/program extension, other wallet providers, physical mobile handoff or sustained service uptime. The test did not establish that the browser closed before execution, so no closed-browser ordering claim is made. Off-chain conditions and routing still depend on fresh provider data and the worker; liquidity, slippage and network conditions can prevent fills.
