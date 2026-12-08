export interface WalletBrowserLink {
  name: "Phantom" | "Solflare";
  href: string;
}

const APP_ORIGIN = "https://app.oskren.space";
const PUBLIC_WORKSPACE_PATHS = new Set(["/", "/rules", "/plans", "/activity"]);

/** Device hint only; this does not detect an installed wallet or its availability. */
export function isMobileDevice(userAgent: string, maxTouchPoints = 0): boolean {
  return (
    /Android|iPhone|iPad|iPod/i.test(userAgent) ||
    (/Macintosh/i.test(userAgent) && maxTouchPoints > 1)
  );
}

/**
 * User-clicked browser handoffs, not wallet authentication or session transfer.
 * Only public Oskren workspace routes and an explicit Demo/Live mode cross apps.
 * Browse formats checked against the official docs on 6 December 2026:
 * https://docs.phantom.com/phantom-deeplinks/other-methods/browse
 * https://docs.solflare.com/solflare/technical/deeplinks/other-methods/browse
 */
export function walletBrowserLinks(currentUrl: string): WalletBrowserLink[] {
  let current: URL;
  try {
    current = new URL(currentUrl);
  } catch {
    return [];
  }
  if (current.origin !== APP_ORIGIN || current.username || current.password)
    return [];

  const pathname =
    current.pathname === "/" ? "/" : current.pathname.replace(/\/$/, "");
  if (!PUBLIC_WORKSPACE_PATHS.has(pathname)) return [];

  // Rebuild instead of forwarding the original URL: query/hash may contain
  // private rule settings, wallet identities, login proofs or referral values.
  const target = new URL(pathname, APP_ORIGIN);
  const modes = current.searchParams.getAll("mode");
  if (modes.length === 1 && (modes[0] === "demo" || modes[0] === "live"))
    target.searchParams.set("mode", modes[0]);

  const destination = encodeURIComponent(target.href);
  const referrer = encodeURIComponent(APP_ORIGIN);
  return [
    {
      name: "Phantom",
      href: `https://phantom.com/ul/browse/${destination}?ref=${referrer}`,
    },
    {
      name: "Solflare",
      href: `https://solflare.com/ul/v1/browse/${destination}?ref=${referrer}`,
    },
  ];
}
