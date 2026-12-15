import type { Config, Mixpanel } from "mixpanel-browser";

// Project tokens are public ingestion identifiers, never admin credentials.
export const MIXPANEL_TOKEN = "757417f044b96c2bb0d97bb2da569536";
export const ANALYTICS_EVENTS = [
  "page_viewed",
  "landing_cta_clicked",
  "navigation_clicked",
  "editor_changed",
  "automation_step_viewed",
  "wallet_connect_clicked",
  "wallet_connected",
  "editor_select_clicked",
  "rule_test_opened",
  "rule_test_completed",
  "rule_save_clicked",
  "rule_saved",
  "plan_activated",
  "plan_paused",
  "plan_stopped",
  "strategy_saved",
  "strategy_armed",
  "strategy_paused",
  "strategy_resumed",
  "strategy_stopped",
  "strategy_revoked",
  "withdrawal_confirmed",
  "share_created",
  "app_error",
] as const;
export type AnalyticsEvent = (typeof ANALYTICS_EVENTS)[number];
export type AnalyticsProperties = {
  share_method?: "copy_link" | "download_image";
  mode?: "demo" | "live";
  step?: "trade" | "trigger" | "review";
  editor?: "visual" | "actions";
  action?: "buy" | "sell" | "dca" | "both";
  source?: "landing" | "portfolio" | "rules" | "plans" | "activity";
  outcome?: "passed" | "blocked" | "failed" | "confirmed" | "simulated";
  error_code?:
    "network" | "validation" | "permission" | "unavailable" | "unknown";
  node_count?: number;
  condition_count?: number;
};
const enums: Record<string, readonly string[]> = {
  share_method: ["copy_link", "download_image"],
  mode: ["demo", "live"],
  step: ["trade", "trigger", "review"],
  editor: ["visual", "actions"],
  action: ["buy", "sell", "dca", "both"],
  source: ["landing", "portfolio", "rules", "plans", "activity"],
  outcome: ["passed", "blocked", "failed", "confirmed", "simulated"],
  error_code: ["network", "validation", "permission", "unavailable", "unknown"],
};
export function safeProperties(
  input: AnalyticsProperties,
): Record<string, string | number> {
  const result: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(input)) {
    if (typeof value === "string" && enums[key]?.includes(value))
      result[key] = value;
    if (
      ["node_count", "condition_count"].includes(key) &&
      typeof value === "number" &&
      Number.isInteger(value) &&
      value >= 0 &&
      value <= 200
    )
      result[key] = value;
  }
  return result;
}
export function privacyRequested(
  nav: Pick<Navigator, "doNotTrack"> & { globalPrivacyControl?: boolean },
  windowDnt?: string | null,
) {
  return (
    nav.doNotTrack === "1" ||
    nav.doNotTrack === "yes" ||
    windowDnt === "1" ||
    nav.globalPrivacyControl === true
  );
}
const paths = ["/", "/landing", "/rules", "/plans", "/activity"];
export function safePage(path: string) {
  return paths.includes(path) ? path : "/other";
}
export function safeAttribution(
  search: string,
  referrer: string,
): Record<string, string> {
  const query = new URLSearchParams(search),
    result: Record<string, string> = {};
  const allowed: Record<string, readonly string[]> = {
    utm_source: [
      "x",
      "twitter",
      "github",
      "coingecko",
      "superteam",
      "google",
      "telegram",
      "discord",
      "linkedin",
    ],
    utm_medium: ["social", "organic", "referral", "email", "community"],
    utm_campaign: [
      "long-tail",
      "long_tail",
      "hackathon",
      "launch",
      "build-in-public",
    ],
  };
  for (const [key, values] of Object.entries(allowed)) {
    const value = query.get(key)?.toLowerCase();
    if (value && values.includes(value))
      result[
        key === "utm_campaign"
          ? "campaign_name"
          : key.replace("utm_", "campaign_")
      ] = value;
  }
  if (referrer) {
    try {
      const host = new URL(referrer).hostname;
      result.referrer_host = [
        "oskren.space",
        "app.oskren.space",
        "x.com",
        "t.co",
        "twitter.com",
        "github.com",
        "www.google.com",
        "www.coingecko.com",
        "superteam.fun",
      ].includes(host)
        ? host
        : "other";
    } catch {
      /* Malformed referrers are omitted. */
    }
  }
  return result;
}
export const privacyConfig: Partial<Config> & {
  track_marketing: boolean;
  stop_utm_persistence: boolean;
} = {
  api_host: "https://api-js.mixpanel.com",
  autocapture: false,
  track_pageview: false,
  ip: false,
  ignore_dnt: false,
  track_marketing: false,
  store_google: false,
  save_referrer: false,
  stop_utm_persistence: true,
  persistence: "cookie",
  cross_subdomain_cookie: true,
  secure_cookie: true,
  record_sessions_percent: 0,
  record_console: false,
  record_network: false,
  property_blacklist: [
    "$current_url",
    "$referrer",
    "$referring_domain",
    "$initial_referrer",
    "$initial_referring_domain",
    "$pathname",
    "$search_engine",
    "$initial_utm_source",
    "$initial_utm_medium",
    "$initial_utm_campaign",
    "utm_source",
    "utm_medium",
    "utm_campaign",
    "utm_term",
    "utm_content",
  ],
};
export function analyticsEnvironment(
  hostname: string,
): "production" | "development" {
  return hostname === "oskren.space" || hostname === "app.oskren.space"
    ? "production"
    : "development";
}
let client: Mixpanel | null = null;
let loading: Promise<void> | null = null;
let lastPage = "";
const queue: {
  event: AnalyticsEvent;
  properties: Record<string, string | number>;
}[] = [];
let attribution: Record<string, string> = {};
function permitted() {
  return (
    typeof window !== "undefined" &&
    !privacyRequested(
      navigator,
      (window as Window & { doNotTrack?: string }).doNotTrack,
    )
  );
}
export function initializeAnalytics(): Promise<void> {
  if (!permitted()) return Promise.resolve();
  if (loading) return loading;
  attribution = safeAttribution(window.location.search, document.referrer);
  loading = import("mixpanel-browser")
    .then(({ default: sdk }) => {
      if (!permitted()) {
        queue.length = 0;
        return;
      }
      sdk.init(MIXPANEL_TOKEN, {
        ...privacyConfig,
        ...(window.location.hostname === "oskren.space" ||
        window.location.hostname === "app.oskren.space"
          ? { cookie_domain: ".oskren.space" }
          : {
              secure_cookie: window.location.protocol === "https:",
              cross_subdomain_cookie: false,
            }),
      });
      client = sdk;
      for (const item of queue.splice(0))
        client.track(item.event, item.properties);
    })
    .catch(() => {
      queue.length = 0;
    });
  return loading;
}
export function track(
  event: AnalyticsEvent,
  properties: AnalyticsProperties = {},
) {
  if (!permitted() || !ANALYTICS_EVENTS.includes(event)) return;
  void initializeAnalytics();
  const data = {
    ...safeProperties(properties),
    ...attribution,
    environment: analyticsEnvironment(window.location.hostname),
  };
  try {
    if (client) client.track(event, data);
    else {
      if (queue.length < 40) queue.push({ event, properties: data });
      void initializeAnalytics();
    }
  } catch {
    /* Analytics must never block editing, signing or navigation. */
  }
}
export function trackPage(pathname: string) {
  if (!permitted()) return;
  const page = safePage(pathname),
    site = window.location.hostname === "oskren.space" ? "landing" : "app";
  const key = `${site}:${page}`;
  if (key === lastPage) return;
  lastPage = key;
  void initializeAnalytics();
  // Only a bounded route name is recorded; query strings and hashes never leave.
  try {
    const data = {
      page,
      site,
      ...attribution,
      environment: analyticsEnvironment(window.location.hostname),
    };
    if (client) client.track("page_viewed", data);
    else if (queue.length < 40)
      queue.push({ event: "page_viewed", properties: data });
  } catch {
    /* A blocked analytics endpoint cannot affect the page. */
  }
}
