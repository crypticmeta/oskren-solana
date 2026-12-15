---
name: Oskren
description: A clean SaaS workspace for composing and reviewing Solana trade rules.
---

# Oskren design system

## Compact activation review — 15 December 2026

Operate refinement: use the already connected, verified wallet automatically. Review the rule once, its allocation and the execution reserve, then offer one primary approval action. Keep custody, slippage, account rent, expiry and vault addresses in one collapsed Details disclosure. Preserve exact transaction validation, pending-state truth and recovery; a shorter review must not broaden spending authority. Show the localhost preview before any deployment.

## Public Live activation and execution reserve — 15 December 2026

This refinement is an Operate flow. Retain the existing palette, typography, orca, native controls and visual editor default. Remove the Demo switch and sample holdings from the public product. Guests can inspect real market data and compose drafts; wallet verification, funded allocations and explicit owner approval remain required.

Activation reviews the trade allocation plus one small refundable SOL execution reserve for the whole logical plan. Show actual fees used, available credit and pending amounts in plan details. Top-up and refund reviews state the exact amount, network fee, recipient and finality. Execution reserves are service-held credits, separate from the user-controlled trading vault; disclose that custody plainly. Never show an unconfirmed deposit or refund as complete. Unknown outcomes retain their reservation.

Public Live accepts any verified Solana wallet. Historical simulation data stays stored but is absent from public views, write APIs and production worker execution. Shared links open unactivated drafts. Preserve all ownership, confirmation, cancellation and recovery boundaries. These changes require deployment verification and a separately approved funded test; no filled-trade claim follows from a build or UI fixture.

## Activation and plan management — 15 December 2026

Treat Activate as one recoverable operation: review the allocation and network costs, approve the owner transaction, confirm funding, then start server-side monitoring. A pending transaction or prepared review is never labelled active. Persist the request for the exact reviewed strategy revision so closing the tab after submission does not interrupt activation. Preserve explicit cancellation, recovery from an unknown transaction outcome, and access to deposited funds.

Plans is an Operate surface. Use compact summaries and one state-appropriate primary action. Move vault transactions, permission management, limits and withdrawals into clearly labelled details. Separate Demo and Live lists using the selected mode; mode-scoped requests and immutable execution modes preserve the storage boundary. Keep actual mode and execution requirements visible. Existing visual graph plans retain their actual approval model.

Display canonical wrapped SOL as SOL in trade labels, while preserving its mint identity and exact accounting. Native SOL reserved for fees and wrapped trade balances remain distinguishable wherever spending or recovery depends on that distinction. Never display native SOL as available wrapped funding without implementing the conversion.

## Current direction

The user requested a new modern, clean SaaS design across landing, app and dashboard on 10 December 2026. This replaces the earlier Midnight lines presentation. Preserve Oskren and the exact original orca artwork, product behavior, routes and data truth.

The system takes its type, density and reference-blue emphasis from precise Swiss information design. Its signature is the readable signal → condition → independent action connection, expressed as an interactive diagram on the landing and an editable workspace in the app. Navigation remains familiar web navigation.

## Modes and purpose

- Landing: Persuade. Understand visual entry/exit rules, adjust an illustrative example, enter Demo. Live beta limitations stay visible.
- Portfolio: Operate. Read supported value, freshness and holdings, select a basket or create a plan. Disconnected users get compact first-use setup.
- Rules: Operate. Compose a graph with contextual editing, inspect connections, test conditions and save a draft.
- Plans: Operate. Find a plan, understand status/mode and take the next action; disclose full settings on demand.
- Activity: Operate. Find outcomes and approval/recovery needs; inspect evidence and attempts on demand.

## Palette

Light: background #f7f8fa, surface #ffffff, raised #f1f3f6, ink #181b25, muted #626977, separator #e2e5eb, control boundary #818895, cobalt action #315bea and hover #2347ca. Selected #edf1ff. Sidebar graphite #181a20, ink #f5f6f8, muted #a5abb7, selected #2b2e37.

Dark: background #101115, surface #191b21, raised #22252d, ink #f1f3f7, muted #a5adbc, separator #343944, control boundary #707a8c. Text/link cobalt #a2b8ff; filled action #315bea with white text. Never use the light text/link cobalt as a white-text button fill. Focus #a2b8ff.

Buy green, Sell coral and condition amber have independent semantic light/dark tokens. Words/icons reinforce color. Data unavailable, stale, loading, failed and successful remain distinct states. No fabricated chart values or unsupported performance claims.

## Typography and rhythm

Self-hosted Geist Variable from the installed package. Body 14–16px with 1.5–1.6 leading; utility/data labels 12–13px; app heading 26–30px; subheading 16–20px. Landing display scales approximately 42–72px according to available width. Use tabular numerals for amounts and comparisons. Monospace only for addresses/code if useful. No text baked into screenshots.

Spacing tiers: 4, 8, 12, 16, 24, 32, 48, 64px. App content gutters 32px desktop /24px tablet /16px phone. Controls 40–44px with larger mobile targets. Corners 8px controls, 12px containers, 10px graph nodes. Use separators and low elevation; do not turn every text group into a card.

## Shell and components

Sidebar 224px desktop; compact rail automatically at intermediate sizes; four labeled bottom destinations on phone. Light shell surfaces are neutral; charcoal navigation anchors the app. Page title and primary action align in one row, wrapping naturally on narrow screens. Header holds navigation control, mode context, theme and wallet. The Demo/Live switch visibly scopes new rules, not historical-record filtering. Wallet connection has one entry point in the shared header; Portfolio onboarding does not duplicate the action.

Reuse native buttons/inputs/selects, the current Modal and custom disclosure affordances, SegmentedChoice, InputGroupField, wallet states, token picker and React Flow. Shadcn sidebar/table/input and Magic UI Animated Beam were inspected live; no installation is needed because the app uses plain CSS, native dialogs and an established graph. Do not initialize Tailwind or duplicate components only to follow a library pattern.

Record pages use a real search input and native select filters with clear labels. Compact summaries expose status and mode, full details expand via custom-chevron native disclosure. Hash-linked runs expand on arrival. No-results states retain filters and offer clear reset. Preserve all Live approval and retry controls.

## Rules

The canvas is the main desktop working plane, with neutral node surfaces, restrained semantic labels and colored actual connections. A compact toolbar supplies blocks and view controls. Do not add a permanent inspector. Contextual settings stay focused in a dialog/bottom sheet. Mobile uses compact block summaries with source labels and a visible route to Map; no lost graph functionality.

## Responsive behavior

Verify 320/390/768/1024/1440px. Collapse the sidebar before it constrains the workspace. Avoid document-level horizontal scroll; the graph/table itself may retain essential two-dimensional behavior. Keep long labels, tiny-token prices, large balances, zero/missing values and partial results legible. Account for fixed bottom navigation and safe areas. Zoom/text-spacing must preserve controls.

## Motion and accessibility

Purposeful landing entrance/branch emphasis; app hover, selection and disclosure feedback at about 140–220ms. Use real selected/evaluated state for diagnostic traces; do not imply automatic trading. Reduced motion renders final states without travel. Visible focus, semantic labels, keyboard alternatives to dragging, native modal containment/Escape/restoration, >=4.5 normal text contrast and >=3 relevant non-text contrast. Skip link uses button fill/ink tokens. Larger 44px product targets supplement the actual 24px AA rule and exceptions.

## Product truth

Demo uses live market observations with simulated execution in the actual product. Development screenshot fixtures are visibly labeled, never inserted as public fallback. Live is experimental and a funded end-to-end wallet swap remains unverified. New Live visual graphs use explicit vault funding through the shared deployed execution engine. Historical wallet-approved graph trades retain individual approval without automatic conversion. Missing/stale data blocks affected evaluation. Signal assets and traded tokens are independent, and Buy uses an explicit USDC allocation.

## Persistent Actions extension

Rules opens the Visual editor by default. Automations is the optional alternative for a single Buy, single Sell, or DCA. Existing graph edit/share links continue to open the visual editor. Every change is retained automatically; complete drafts sync to the server, and Activate waits for the latest saved version before opening explicit review. Editing never activates a plan or grants spending authority. Reuse the current native fields, segmented choice and custom-chevron disclosures. Show essential action/amount/start settings first and disclose lifecycle, repetition, expiry and execution bounds. No expiry is the default. New behaviour extends the established palette, type, spacing and modes.

Plans and Activity combine persistent strategies with existing graph records, using one page heading and avoiding contradictory first-use states. Strategy rows show actual mode, allocation, lifetime, next scheduled action, status and blocking reason. Pause, resume, stop, separate position exits, owner authorisation, revocation and withdrawals have distinct labels and review states. No duplicate connect-wallet control.

## Validation and finish

Check every route plus editor/token/wallet/modals at mobile, intermediate and desktop sizes in both themes. Exercise real interactions and representative failure/empty states. The initial local API503 was resolved by starting the project development PostgreSQL service; final state API returns200. Browser fixtures prove representative layouts only. Run relevant tests, typecheck, build, then Impeccable polish with rendered checks. Report local work separately from deployment.

## Finish review — 10 December 2026

Implemented replacement design across all five routes. Full test suite564/564, TypeScript and production build passed. Independent integration polish checked30 route/viewport/theme cases (5routes×1440/768/390×light/dark); root checked20 real production-preview cases including320px. No document overflow or pageerrors in those sweeps. Populated connected-wallet/record layouts used visibly labeled browser-only fixtures; real Demo draft save, edit, reload and persistence were verified against local PostgreSQL. Dark graph-specificity drift found during polish was fixed and verified in the final build. Local only; no deployment, activation or wallet signing. Core text/button/control contrast pairs were calculated; comprehensive accessibility conformance and physical touch remain outside this verification.

## Final UI refinement — 15 December 2026

Preserve the incumbent palette, Geist typography, exact orca, semantic action colors and familiar navigation. Workspace settings and its source/reset dialogs are removed. Keyboard focus uses a restrained shared ring, while pointer focus avoids oversized outlines. Condition testing is an inline preview with reversible slide/reveal motion, live simulated action feedback, a current-price reset and reduced-motion support. It never changes the saved condition or places a trade. Drafts distinguish device recovery, server saving, acknowledged saves and sync failures. Existing activated automations expose a read-only summary rather than an editable Activate form.

Traffic and journey analytics use anonymous Mixpanel events with production/development labels. No form values, wallet addresses, balances, signed data, full URLs or replay recordings are collected. Do not label analytics clicks as confirmed trading outcomes.

## Number formatting

Use Decimal arithmetic for display rounding, retaining decimal strings beyond JavaScript integer precision. USD valuations use two decimals and HALF_UP rounding; unit prices below one dollar retain four significant digits, with a clear cutoff for values below twelve decimal places. Token allocations and signing reviews retain each mint’s exact decimals; USDC allocations retain up to six decimals. Provider-price autofills are formatted once as plain editable values. Never reformat while typing, round atomic payloads, or turn tiny nonzero holdings into a displayed zero.

## Automation setup simplification — 15 December 2026

The user's current priority is reducing cognitive load before resuming a funded test. Keep the Visual editor as the default and refine only the optional Automations setup. This is an Operate surface: a quiet, linear sequence with one decision group and one primary action at a time, using existing Geist, cobalt, neutral surfaces, field styles and custom chevrons.

Use three steps: **Trade** (single Buy, single Sell or optional DCA; token and exact amount, schedule only for DCA), **Trigger** (start after activation or wait for conditions), and **Review** (plain-language action, trigger, maximum allocation, mode and trading limits). Derive a useful name when the user leaves the optional name empty. Expose lifecycle conditions, crossing/sustained triggers, repetition, expiry and execution overrides only through clearly labeled optional disclosures. No new wallet, vault or execution model is introduced by this refinement.

Show numbered progress because sequence is meaningful. Back and completed-step navigation preserve fields and autosave. Validate the current step rather than allowing hidden required inputs to block it; route errors to the relevant visible field. Store setup progress with account/mode-scoped device recovery, without losing stable draft identity, replay-safe saving or conflict protection. Changing steps never activates, requests a signature or transfers funds. Final activation reviews the latest acknowledged definition and preserves explicit vault authorization and activation boundaries.

Keep saved-strategy management in Plans, with only a quiet link from the builder. Avoid repeating the full record/actions list and empty-state instructions below the setup. Review offers direct Edit links for Trade and Trigger. Use a short, interruptible directional transition and reduced-motion final states; move keyboard focus to the current step heading without a large pointer-focus outline. Check 320/390/768/1440 widths in both themes, keyboard/Enter behavior, invalid DCA/condition recovery, refresh/back recovery, and Demo activation. Report funding and signing evidence separately from UI verification.

## Live visual graph activation

The primary action remains **Activate**. For a new Live graph, review the exact action allocations, aggregate funding amounts, vault count, funding transaction count, permission lifetime and SOL fees before requesting wallet approval. Several targets may require several vaults and transactions in one approval batch. The owner approves the initial allocation; later matching actions need no per-trade wallet prompt. Preserve the graph's exact conditions and independent action semantics; never imply an atomic bundle or that a Sell will fund a Buy.

Show **Waiting for wallet approval**, **Confirming funding**, **Monitoring**, **Paused**, **Needs attention**, **Completed** and **Stopped** truthfully. Monitoring requires confirmed transactions and policy/current-balance checks for every member. An unsigned review never starts monitoring. After submission, explain that the worker continues if the page closes. A missing operator fee reserve blocks preparation before customer funds move and identifies the operator action needed.

Keep recovery in the existing plan details: reuse an unresolved signed submission, prepare only remaining failed allocations, and expose owner withdrawal/revocation independently. Cancellation stops future activation or actions; already submitted transactions still reconcile. Preserve historical graph approval controls where they still apply. The bridge deployment is verified; a real funded swap remains unverified. Avoid guarantees about market opportunities, timing or fills.

Focused UI/UX Pro Max guidance verified for this surface: visible multi-step progress, actionable error recovery and predictable Back behavior. The existing native fields, segmented choices and modal are retained; inspected shadcn form/accordion primitives and Magic UI search did not justify new dependencies for this scope.

## Shared trading token selection

Automations and the visual editor use the same `TokenPicker`, including modal search, mint identity, registration feedback, focus handling and responsive layout. Buy searches by name, symbol or full mint and selects a newly discovered token only after server-confirmed registration. The setup form must not maintain a separate list of supported choices.

Sell once, DCA Sell and visual Sell use one mode-aware available-balance helper. The picker shows only eligible holdings with a positive unreserved amount and displays that amount beside each token. Demo quantities come from the simulated portfolio; Live quantities require a ready, matching wallet snapshot with no simulated modifications. Restricted tokens, the USDC funding/proceeds asset and unsupported assets stay out of Sell choices. Search filters these holdings rather than introducing unowned market results. Token selection remains separate from wallet authority, activation and funding.

Activation progress and errors appear above the editor and plan list, where they remain visible after Activate. Reuse the shared error banner; a funding failure must not look like an unresponsive button.
