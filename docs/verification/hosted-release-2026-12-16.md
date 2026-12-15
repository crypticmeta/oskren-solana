# Hosted release — 16 December 2026

Verified at `2026-12-15T19:15:52.834272+00:00`.

The application and persistent worker were deployed from commit `da8743c80e103e379ff13e008869b0f64aa247a8`, release `20261215T190641Z-d4a6c9e90dd9`. The merged tree exactly matches the reviewed source that passed all **888 local tests with zero skips**, TypeScript, formatting and the optimized Next.js build.

## Observed checks

- Both [app.oskren.space](https://app.oskren.space/release.json) and [oskren.space](https://oskren.space/release.json) serve the matching release ID and Git commit.
- The public health endpoint reports database and worker ready. Web and worker containers are healthy; market observations resumed after cutover.
- The public visual editor loaded with the existing verified wallet session and fresh CoinGecko observations.
- Public Live participation and the existing worker-only signing-key boundary were preserved. The Solana program was unchanged.
- A fresh database backup was validated and verified off-server before cutover. Production data and neighboring services were preserved.

The release keeps new unsigned activation reviews as editable Drafts until the complete exact signed funding batch is durably accepted. Temporary signing diagnostics are absent. Historical owner-only unsigned test data was left as requested.

## Demo and funded evidence

[Watch the public Oskren demo](https://x.com/oskrendotspace/status/2132916812182642816) — 36.3 seconds. Playback and the published account were checked on X.

The [recorded 10 USDC → 61.029093 CARS Buy](local-mainnet-cars-2026-12-16.md) is a finalized mainnet transaction made through the local application and worker. This release’s health and browser checks do not establish a further funded production-origin activation, a real refund, Sell/DCA execution or closed-browser ordering. No funding or trade was performed during deployment.
