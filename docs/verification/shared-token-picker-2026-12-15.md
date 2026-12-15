# Shared token selection — 15 December 2026

Automations now uses the visual editor's existing searchable `TokenPicker` rather than a separate native select limited to registered assets. Both share the search, mint presentation, registration confirmation, recovery states, focus handling and modal layout. A newly selected token reaches the automation draft only after successful server registration and a matching owner/mode/draft scope check.

Visual Sell, Sell once and DCA Sell share `availableTradeBalances`. It uses exact atomic arithmetic to subtract reservations, excludes zero, restricted and unsupported holdings, and keeps USDC out of the target list. Live requires a ready wallet import matching the current owner address and portfolio, without simulated modifications. Demo uses its current simulated ledger. Rows show available token amounts, and the modal identifies Demo versus wallet-snapshot holdings. Buy retains market and mint search.

## Checks

- TypeScript, formatting and `git diff --check` passed.
- All **87 tests across five files** passed, covering token search/picker behavior, balance source and exact arithmetic, and automation form/setup behavior. The broader application suite was not repeated for this scoped UI change.
- Browser checks used an isolated local database schema with Live automation disabled. Buy searched for Raydium, registered the canonical mint and selected RAY beyond the starter assets. RAY had no holdings and stayed absent from Sell, including when searched by name. Switching to Sell cleared that unavailable selection.
- Sell displayed the three positive sample holdings and their available amounts. DCA Sell used the same list. Live with no imported wallet showed an empty state instead of substituting Demo balances. No wallet connection, signing or funded activation was performed.
- A valid BONK DCA Sell draft retained its selected token, amount, budget and direction after acknowledged autosave and refresh.
- The visual Sell settings opened the same holdings-only picker. Escape dismissed the inner token modal, retained the outer settings and restored its trigger focus.
- The modal was inspected at 320, 390, 768 and 1440 CSS pixels in both themes: **eight cases**, with no document or dialog horizontal overflow. Modal bounds and private screenshots were recorded. Theme and viewport overrides were restored.
- No application-origin console error was observed. Installed wallet extensions emitted their existing provider-injection collisions.

The local development process later exited with SIGTERM; no application exception was recorded. Browser checks had completed, and the task's local worker was stopped afterward. This does not establish funded trading, physical mobile-wallet behavior or a complete browser/device matrix.

Production build, deployment and public verification are recorded separately after release. The contract and server-side trading permissions were not changed by this UI refinement.
