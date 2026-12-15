# Automation setup verification — 15 December 2026

## Scope and behaviour

The optional Automations editor now presents Trade → Trigger → Review. Trade contains Buy once, Sell once and optional DCA. Trigger offers After activation or When conditions match; lifecycle, repetition and execution overrides sit behind optional controls. Review shows the exact trade, start condition, allocation, mode and any selected limits before an explicit Activate action. The visual editor remains the default.

Back and Edit retain entries. Existing owner/mode recovery, stable draft IDs, serialized autosave, revision conflicts and server-side permissions remain in use. Invalid edits remain recoverable locally. A final activation freezes editing while the latest save completes and checks the acknowledged definition before arming. Prepared vault policies remain immutable and have a read-only continuation path for authorisation or activation after confirmation.

Saved automation management lives in Plans. The builder no longer repeats the strategy list or its empty state. No contract, execution engine, wallet permission or backend activation policy changed in this release.

## Local checks

- TypeScript and source formatting checks passed; `git diff --check` passed.
- All 23 focused form/setup tests and 15 analytics tests passed. Coverage includes step-specific validation, exact comparison thresholds, grouped conditions, DCA/repetition caps and bounded analytics properties.
- The full suite completed with 774 passed and one timeout across 775 tests in 62 files. The only failure was the existing 501-session worker-fairness case exceeding its normal 15-second limit while unrelated CPU-intensive processes were running. An isolated rerun of both fairness tests passed with a 60-second test allowance (19.65 seconds for the file). No scheduler source or timeout setting was changed.

## Browser verification

Chrome's crypticmeta profile exercised the running local app. A 24-case matrix covered Trade, Trigger and Review at 320, 390, 768 and 1440 pixels, in light and dark themes. None of those cases had document-level horizontal overflow. Reduced motion disabled the step animation. Temporary viewport, network and motion overrides were reset after testing.

Verified interactions:

- Refresh restores the current step; Back, Edit and mode recovery preserve entered values.
- Zero trade amounts, insufficient DCA budgets and zero intervals stay on Trade and focus their own labelled field.
- An invalid second condition focuses that condition, links the visible error through `aria-describedby`, and leaves unrelated optional controls closed.
- Review preserves `55.123456` and a strict Above comparison rather than rounding the threshold or changing its meaning.
- A DCA review shows both the per-cycle trade cap and repetition/cooldown limits, with the correct lifetime allocation.
- Sell once uses token units and reviews the exact token allocation.
- Keyboard Enter advances a valid Trade step without activating it.
- Under a temporary 3000 ms network delay, final Demo activation disabled editing and navigation until the latest named save was acknowledged. It routed to Plans and completed exactly one local simulated 10-USDC purchase. No real funds moved.
- Plans' Review / edit link recovered the selected owned draft and its exact limits.

Installed wallet extensions emitted provider-injection collisions. No application-origin console error was observed during these checks. Private screenshots and geometry receipts are retained outside the repository; local development captures are not represented as production screenshots.

## Financial boundary

The real funded test is paused at the user's request. Existing production access remains restricted to one private pilot owner. This UI work did not fund the executor, sign an allocation, arm the real strategy or verify a funded Jupiter swap. A prior unsigned vault-preparation request does not establish authorisation or funding.

## Deployed checks

Release `20261215T125027Z-a5fc6f02efac` deploys exact application source `1ba0c9eabb9908b58f917e43cc49228508f71413`. The production build and isolated migration/credential checks passed. Independent public HTTP checks confirmed the release on both domains and ready database/worker health. The database, neighboring containers, edge proxy, private pilot restriction and worker-only signing mount were preserved.

The public browser rendered the Trade form on desktop and at 390 pixels with no document overflow. Empty-amount validation kept focus on the amount and linked its error. Opening Rules without a surface parameter selected the Visual editor. The existing prepared Live draft showed its exact allocation, trigger, execution limits and no-expiry policy with an authorisation continuation action; that action was not clicked. No public strategy was activated or funded in these checks. The mobile screenshot in `docs/screenshots/automation-setup.jpg` was captured from the public release without a wallet identifier visible.

The prior dark-theme preference and temporary viewport settings were restored. Console errors on the inspected public tab came from installed Phantom/Zerion extensions; no application-origin console error was observed. The [production release record](../production-release-2026-12-15.md) and [public evidence](automation-stepper-release-2026-12-15.json) contain the deployment receipt separately from local Demo execution.
