# Product analytics

Oskren uses the official `mixpanel-browser` SDK, pinned to 2.87.0. Its dedicated project is **Oskren**, project `4091912`, in the Coderixx organization, with US data residency and Asia/Kolkata reporting timezone. This is separate from Rumolark. The public ingestion token is bundled with the client; no administrator credential or API secret is required by the app.

## Traffic and journey

The root layout mounts one analytics component on landing and app routes. Page views are sent manually for Portfolio, Rules, Plans, Activity and Landing. Repeated React effect setup does not double-count an unchanged page; navigation away and back counts as another view. Query strings, fragments and dynamic path segments are excluded. Every event has an `environment` property: only `oskren.space` and `app.oskren.space` are `production`; localhost and previews are `development`. Filter production reports to `environment = production` so QA activity is excluded.

The SDK stores an anonymous cookie shared by `oskren.space` and `app.oskren.space`, so landing and app navigation can belong to one anonymous journey. It does not identify visitors by a wallet, application account, email or signed challenge. Clearing cookies starts a new anonymous visitor. Browser restrictions and blockers can prevent analytics, so counts are observations rather than a census.

Safe acquisition properties include allowlisted campaign source, medium and campaign name, plus a known referrer hostname or `other`. UTM content/term and arbitrary campaign values are discarded. Full referrer URLs are never sent.

## Events

`track(event, properties)` in `src/client/analytics.ts` validates an explicit event list and enum/count properties at runtime. Unknown keys are discarded even if a JavaScript caller bypasses TypeScript. Counts are bounded integers. Never add amounts, balances, token mints, wallet/account IDs, plan/strategy names, form contents, full URLs, transaction bytes, signatures or raw error messages.

- Traffic and intent: `page_viewed`, `landing_cta_clicked`, `navigation_clicked`, `editor_select_clicked`, `wallet_connect_clicked`, `rule_save_clicked`.
- Editor feedback: `editor_changed`, `rule_test_opened`, `rule_test_completed`, `share_created`.
- Automation setup: `automation_step_viewed` with bounded `step = trade | trigger | review` and `mode = demo | live`. This measures progression through the visible form without sending draft IDs, names, tokens, amounts or condition values.
- Confirmed application actions: `wallet_connected`, `rule_saved`, `plan_activated`, `plan_paused`, `plan_stopped`, `strategy_saved`, `strategy_armed`, `strategy_paused`, `strategy_resumed`, `strategy_stopped`, `strategy_revoked`, `withdrawal_confirmed`.
- Coarse failures: `app_error` with a fixed error category.

Completion events belong after successful application responses, not on button clicks. `share_created` fires after a successful clipboard write or a validated PNG response has started its browser download; the bounded `share_method` distinguishes those paths. It does not assert that a file was written to disk. Wallet authentication is distinct from a trading permission. A strategy being armed does not prove a real swap. `mode` and `outcome` distinguish Demo simulation from confirmed Live outcomes.

## Privacy and reliability

Do Not Track and Global Privacy Control prevent initialization and event submission. IP enrichment is disabled. Autocapture, automatic page tracking, automatic marketing collection, session recording, console recording and network recording are disabled. SDK URL/referrer/UTM defaults are blacklisted; only the bounded values above are supplied manually. No forms or DOM snapshots are recorded.

The SDK loads dynamically after the interface mounts. Pending events have a 40-entry bound. Failed imports, blocked endpoints and tracking errors do not block navigation, editing, saving or wallet interactions. Tracking is client-side and best effort; it is not a financial audit log or settlement record.

Unit checks cover field filtering, acquisition redaction, DNT/GPC, safe routes, duplicate page effects, shared-cookie configuration, queue limits and blocked SDK behavior.

On 15 December 2026, the crypticmeta Chrome profile verified production ingestion in Mixpanel after deployment. The same anonymous visitor appeared across the public landing page and app, including the landing CTA, page views, editor changes, condition-test results, acknowledged autosave and confirmed Demo activation. Inspected event properties included `environment = production` and SDK version 2.87.0; wallet/account IDs, form values, amounts and full URLs were absent. These were release-verification visits, not evidence of organic traffic or customer conversion. The [traffic and journey board](https://mixpanel.com/project/4091912/view/4588823/app/boards#id=11707284) uses production filters; Events and anonymous user profiles provide the chronological event trail.
