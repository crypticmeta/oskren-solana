---
name: Oskren
description: Midnight lines connects readable market signals to independent trade actions.
colors:
  light-background: "#edf2f8"
  light-surface: "#fff"
  light-surface-raised: "#f5f8fc"
  light-ink: "#10213a"
  light-muted: "#526780"
  light-border: "#c5d2e0"
  light-control-border: "#74869b"
  light-primary: "#2455db"
  light-primary-hover: "#163eac"
  light-selected: "#e5edff"
  light-button-bg: "#2455db"
  light-button-hover: "#1b45bc"
  light-button-ink: "#fff"
  light-danger: "#ad372e"
  light-danger-bg: "#fff0ed"
  light-danger-ink: "#97362f"
  light-danger-line: "#d88a81"
  light-success-bg: "#e6f5f0"
  light-success-ink: "#17634f"
  light-success-line: "#78b9a6"
  light-warning-bg: "#fff4d8"
  light-warning-ink: "#805509"
  light-warning-line: "#c8a04c"
  light-sidebar-bg: "#0a192e"
  light-sidebar-ink: "#eff5ff"
  light-sidebar-muted: "#abbdd3"
  light-sidebar-line: "#2e425d"
  light-sidebar-selected: "#183961"
  light-sidebar-accent: "#a7c6ff"
  light-focus-ring: "#2455db"
  light-skeleton-base: "#dce5ef"
  dark-background: "#071427"
  dark-surface: "#102039"
  dark-surface-raised: "#172c47"
  dark-ink: "#f0f5fc"
  dark-muted: "#abbdd3"
  dark-border: "#334963"
  dark-control-border: "#7187a4"
  dark-primary: "#6b9eff"
  dark-primary-hover: "#a0c1ff"
  dark-selected: "#19345a"
  dark-button-bg: "#3168e8"
  dark-button-hover: "#346de8"
  dark-button-ink: "#fff"
  dark-danger: "#ffaaa0"
  dark-danger-bg: "#3b252c"
  dark-danger-ink: "#ffb5ab"
  dark-danger-line: "#b46b65"
  dark-success-bg: "#133b39"
  dark-success-ink: "#8ee0c6"
  dark-success-line: "#398d79"
  dark-warning-bg: "#3b321f"
  dark-warning-ink: "#f1d18b"
  dark-warning-line: "#a88b4e"
  dark-focus-ring: "#86b3ff"
  dark-skeleton-base: "#203650"
  light-trade-buy-bg: "#eaf7f2"
  light-trade-buy-ink: "#17664e"
  light-trade-buy-line: "#388b72"
  light-trade-sell-bg: "#fff0ed"
  light-trade-sell-ink: "#9d392e"
  light-trade-sell-line: "#be6558"
  dark-trade-buy-bg: "#10352f"
  dark-trade-buy-ink: "#a0e4d4"
  dark-trade-buy-line: "#4ac5a8"
  dark-trade-sell-bg: "#3a252f"
  dark-trade-sell-ink: "#ffb9ad"
  dark-trade-sell-line: "#e98376"
  light-flow-signal: "#2455db"
  light-flow-signal-surface: "#eff4ff"
  light-flow-condition: "#95620b"
  light-flow-condition-surface: "#fff8e9"
  light-flow-canvas: "#f4f7fc"
  light-flow-dot: "#c8d5e6"
  dark-flow-signal: "#82adff"
  dark-flow-signal-surface: "#122743"
  dark-flow-condition: "#efbd62"
  dark-flow-condition-surface: "#2b2830"
  dark-flow-canvas: "#0a192e"
  dark-flow-dot: "#2b405b"
  dark-landing-page: "#031125"
  dark-landing-panel: "#0b1c33"
  dark-landing-ink: "#f4f6fb"
  dark-landing-muted: "#b5c5da"
  dark-landing-line: "#536d8d"
  dark-landing-soft-line: "#2a3d57"
  dark-landing-blue: "#367cff"
  dark-landing-button: "#155be3"
  dark-landing-button-hover: "#2870ef"
  dark-landing-amber: "#f1bd4a"
  dark-landing-buy: "#27cdb1"
  dark-landing-sell: "#fc7c73"
  light-landing-page: "#edf2f8"
  light-landing-panel: "#fff"
  light-landing-ink: "#10213a"
  light-landing-muted: "#526780"
  light-landing-line: "#7a91ae"
  light-landing-soft-line: "#c5d2e0"
  light-landing-blue: "#2455db"
  light-landing-button: "#2455db"
  light-landing-button-hover: "#1b45bc"
  light-landing-amber: "#9e6e08"
  light-landing-buy: "#188266"
  light-landing-sell: "#bd534c"
typography:
  landing-display:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "clamp(48px, 5.46vw, 84px)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.035em"
  app-headline:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "36px"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.03em"
  app-title:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "24px"
    fontWeight: 650
    lineHeight: 1.25
    letterSpacing: "-0.025em"
  body:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "16px"
    lineHeight: 1.55
  control-label:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "14px"
    fontWeight: 650
    lineHeight: "20px"
  portfolio-number:
    fontFamily: "Atkinson Hyperlegible Next, Arial, sans-serif"
    fontSize: "38px"
    fontWeight: 650
    lineHeight: 1.15
    letterSpacing: "-0.03em"
rounded:
  control: "9px"
  panel: "12px"
  graph-editor: "14px"
  landing-workflow: "16px"
  landing-node: "18px"
spacing:
  control-gap: "9px"
  compact: "8px"
  row: "16px"
  section: "24px"
  landing-gutter: "48px"
components:
  button-primary:
    backgroundColor: "{colors.light-button-bg}"
    textColor: "{colors.light-button-ink}"
    typography: "{typography.control-label}"
    rounded: "{rounded.control}"
    padding: "10px 20px"
    height: "44px"
  button-secondary:
    backgroundColor: "{colors.light-surface}"
    textColor: "{colors.light-ink}"
    rounded: "{rounded.control}"
    padding: "10px 20px"
  landing-primary:
    backgroundColor: "{colors.dark-landing-button}"
    textColor: "#fff"
    rounded: "{rounded.panel}"
    padding: "18px 28px"
  trade-buy-card:
    backgroundColor: "{colors.light-trade-buy-bg}"
    textColor: "{colors.light-trade-buy-ink}"
    rounded: "{rounded.panel}"
    padding: "14px 16px"
  trade-sell-card:
    backgroundColor: "{colors.light-trade-sell-bg}"
    textColor: "{colors.light-trade-sell-ink}"
    rounded: "{rounded.panel}"
    padding: "14px 16px"
---

# Design System: Oskren

## Overview

**Creative North Star: "Midnight lines"**
Midnight lines makes the connection between a market signal and a trade decision the recognizable identity. A navy ground, porcelain type and colored routes explain the mechanism while quiet borders keep controls legible. The approved Follow the line composition uses an open journey rather than a framed product screenshot.

The landing page persuades through that journey; Portfolio, Rules, Plans and Activity retain familiar navigation, forms and explicit actions. This replacement identity covers the full app and landing page, with deliberate light and dark treatments. The original Oskren orca artwork is immutable; only color and background transparency may adapt.

**Key Characteristics:**

- Readable humanist type and tabular numeric comparisons.
- Color follows signal, condition, Buy and Sell meaning.
- Flat surfaces, restrained borders and familiar app controls.
- Visible Demo/Live distinctions and explicit wallet authority.

## Colors

Navy and porcelain establish quiet contrast; cobalt, amber, mint and coral identify the connected mechanism. Frontmatter names are flattened as `light-*` and `dark-*`; they document the actual scoped CSS variables, not new runtime variable names.

### Primary

Cobalt is the primary action and signal role. App controls use `--button-bg` for filled actions and `--primary` for links and focus-related emphasis. Landing routes use their own `--landing-blue`; do not substitute a low-contrast filled-button color for a text token.

### Secondary

Amber marks conditions. Mint identifies Buy and coral identifies Sell. Graph palette and node surfaces use `--flow-*` and `--trade-*`; landing geometry uses the more saturated `--landing-*` family. These scopes are intentional. Warning, success and danger use their semantic background, ink and line triplets, independent of trade direction.

### Neutral

The app layers `--background`, `--surface` and `--surface-raised`; text uses `--ink` and `--muted`. The sidebar retains its navy palette in either theme. Landing has a separate navy/porcelain treatment in dark mode and pale ground/ink treatment in light mode.

## Typography

**Display / Body / Label Fonts:** Atkinson Hyperlegible Next, Arial, sans-serif. The Latin variable WOFF2 is self-hosted through `public/fonts/atkinson.css`, with weights 200–800 and `font-display: swap`. No separate decorative monospace family is used. Numeric comparisons use `font-variant-numeric: tabular-nums`.

### Hierarchy

- **Display:** landing headline uses the frontmatter fluid scale; at 900px and below it becomes `clamp(38px, 7.7vw, 64px)`.
- **Headline / Title:** the app uses the recorded 36px and 24px roles; graph builder title is 30px. Landing section headings use `clamp(34px, 3.4vw, 52px)`, with a larger workflow heading.
- **Body:** app paragraphs use the recorded body role. Landing explanation is 21px/1.65 with a 64ch measure; disclosure copy is 18px/1.65 and up to 66ch.
- **Label / Data:** app controls use 14px/20px at weight 650. Small supporting copy uses 13px/1.5; portfolio totals use the recorded number role.

## Layout

The desktop app has a fixed 224px sidebar, a flexible workspace and 72px topbar. At 1020px major portfolio and builder grids collapse; at 760px the shell becomes a mobile layout with a wrapping topbar and horizontal navigation. Feature sheets add content-specific adjustments at 1250, 1120, 900, 600, 480, 400 and 360px; these are observed layout thresholds, not a new universal scale.

The landing container is at most 1600px with 48px side gutters, reduced to 32px at 1200px, 24px at 900px and 20px at 560px. The rule journey is horizontal on desktop and becomes a single-column, connected sequence at 900px. Workflow disclosures move from three columns to one. Demo and questions sections change from split columns to one. At 370px the CTA pair becomes one column and tight header/control spacing is reduced. Intermediate adaptations at 1360px and 1000px protect rule labels; a 1700px rule tunes large displays. Keep 320px content legible rather than scaling a desktop canvas screenshot.

Spacing is contextual: app controls use 9px gaps and 10px 20px padding; graph toolbars use 16px gaps. Landing section breaks use generous 120–144px distances on desktop and 68–72px around mobile sections. Preserve that difference in density.

## Elevation & Depth

The landing page is flat: borders and route geometry establish hierarchy without shadows, glass or glow. App panels and graph nodes rely on tonal surfaces and borders. Shadows are reserved for floating overlays.

**Shadow Vocabulary:** the block library uses `0 12px 36px color-mix(in srgb, var(--ink) 16%, transparent)`; the modal uses `0 24px 80px #030a1d40`. Do not spread overlay shadows onto ordinary rows or landing panels.

## Shapes

App buttons use 9px corners, general panels and trade cards 12px, and the graph editor 14px. Landing CTAs use 12px corners, workflow panels 16px and desktop rule controls 18px (14px below 1200px). Thin 1px separators organize content; landing route controls use 2px borders. Routes have rounded caps and joins, visible ports and junctions. Tokens remain circular. Do not make every small label a pill.

## Components

**Buttons — familiar, explicit actions.** The primary uses semantic button background/ink; the secondary uses surface/ink with a border. App buttons have 44px minimum height (the frontmatter height records this minimum, not a fixed height), visible hover color, and 55% opacity with a not-allowed cursor when disabled. Landing primary and outlined secondary CTAs are larger, with fluid type and 64px base minimum height. All keep visible keyboard focus. There is no additional authored global pressed animation; do not invent one in implementation documentation.

**Inputs and selections — quiet fields with clear focus.** App inputs use 42px minimum height, 9px 12px padding, 7px corners and 15px/22px type. Use `--control-border` for editable boundaries and keep `--border` for quiet panel dividers. The control token exceeds 3:1 against the light/dark surfaces used by fields. Keep labels and schema-based recovery text beside fields; invalid Done keeps the field open and focused, while Close and Escape preserve unfinished drafts. Landing inline selects retain native selection behavior, a custom SVG chevron and a 44px minimum target. The panel snippets are visual specimens, not functional product forms.

**Navigation — recognizable product destinations.** Sidebar items use 8px corners and 13px 16px padding, with a navy selected surface and accent text. Hover reinforces the same surface. Preserve route labels and selected state. Landing navigation remains ordinary links with hover underlines; icon controls need accessible names.

**Execution mode — a consequential segmented control.** Demo uses the primary selected treatment; Live uses semantic warning ink, background and border. Retain `aria-pressed` and visible words. Demo uses CoinGecko observations and simulated execution. Live is experimental, and a funded user-wallet trade has not been verified end to end. Login does not authorize spending.

**Trade cards — independent action states.** Buy and Sell cards use the trade background/ink/line triplets, 12px corners and 14px 16px padding. Show an icon and explicit label alongside color. Actions are one-shot and independent; partial completion is possible. Missing or stale data blocks affected evaluations; preserve error and recovery information rather than recoloring a whole plan as successful.

**Rule journey and graph — semantic connections.** The landing journey connects editable signal and condition controls to distinct Buy/Sell branches. The app graph uses 220px nodes, 12px corners, selected outlines, visible handles and a 480px canvas region. Signal and condition surfaces remain scoped to the graph. The signal token may differ from traded tokens. The diagram is live DOM/SVG rather than a screenshot of controls.

Below a 600px editor width, start with readable Blocks and an optional Map view. Each block names its actual incoming connection; independent actions never appear as a serial trade chain. Switching views preserves graph settings and saved positions. Pause editing during a pending save, retain the draft, and show delayed guidance without automatic resubmission. Dialog focus returns to a visible trigger or the editor fallback after a layout change.

**First use and results — clear next actions.** Demo onboarding leads with the wallet-free sample rule. The shared introductory settings are SOL at or above an illustrative $200, Buy JUP with 50 USDC, and independently Sell 25% BONK. Live keeps wallet connection prominent. On phones, plan status shares the mode row and action amounts use the full width. Activity places input and received amounts within the viewport; neutral input labels never imply that a failed trade spent or sold funds.

**Disclosures — custom affordance, native semantics.** Workflow panels, FAQs, plan details and quote details preserve native details/summary behavior but remove default markers. An SVG chevron rotates when open. Preserve hover, keyboard focus, content padding and recovery copy; never add browser-default triangles.

**Motion — one brief path trace.** Landing Buy/Sell paths trace once for 0.5s with `cubic-bezier(0.16, 1, 0.3, 1)`. Controls use short 150–200ms feedback; disclosure chevrons rotate in 200ms. Reduced-motion rules remove animation, transition and smooth scrolling while keeping routes and selected state readable. Do not imply an endlessly executing trade through motion.

This document records local source at the time of generation. The approved composition is `.impeccable/mocks/follow-the-line.png`; review captures are under `.impeccable/review/final-landing/`. Their existence is not a claim of completed visual review, deployment, accessibility conformance or funded swap verification. Workflow receipt state is owned by the review process and is not changed by this documentation.

## Do's and Don'ts

### Do:

- **Do** use the self-hosted Atkinson Hyperlegible Next family with Arial and sans-serif fallbacks.
- **Do** preserve the exact original logo at public/brand/oskren/oskren-logo-transparent-256.png; adapt only color or background transparency.
- **Do** pair route color with words, icons and connection geometry.
- **Do** keep sample holdings, imported snapshots, observations and simulated execution visibly distinct.
- **Do** use the authored 3px visible focus outline and preserve keyboard access.
- **Do** retain custom disclosure chevrons and reduced-motion fallbacks.

### Don't:

- **Don't** redraw, replace or alter the content of the orca mark.
- **Don't** imply that connected actions execute sequentially, repeatedly or as an all-or-nothing group.
- **Don't** imply guaranteed fills, profit or unattended Live trading; each real swap requires wallet approval.
- **Don't** present the unverified funded Live flow as tested end to end.
- **Don't** restore browser-default disclosure triangles or use color alone for status.
- **Don't** turn the open rule journey into decorative cards, a browser frame or a static image of controls.
