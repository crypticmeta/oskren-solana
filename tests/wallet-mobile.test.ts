import { describe, expect, it } from "vitest";
import {
  isMobileDevice,
  walletBrowserLinks,
} from "../src/client/wallet-mobile";

function destination(href: string) {
  const link = new URL(href);
  return decodeURIComponent(link.pathname.split("/browse/")[1]);
}

describe("mobile wallet browser handoffs", () => {
  it("uses each official browse endpoint with an encoded Oskren destination and fixed referrer", () => {
    const links = walletBrowserLinks(
      "https://app.oskren.space/rules?mode=live",
    );
    expect(links).toEqual([
      {
        name: "Phantom",
        href: "https://phantom.com/ul/browse/https%3A%2F%2Fapp.oskren.space%2Frules%3Fmode%3Dlive?ref=https%3A%2F%2Fapp.oskren.space",
      },
      {
        name: "Solflare",
        href: "https://solflare.com/ul/v1/browse/https%3A%2F%2Fapp.oskren.space%2Frules%3Fmode%3Dlive?ref=https%3A%2F%2Fapp.oskren.space",
      },
    ]);
    for (const link of links)
      expect(new URL(link.href).searchParams.get("ref")).toBe(
        "https://app.oskren.space",
      );
  });

  it.each(["/", "/rules", "/plans", "/activity"])(
    "retains only the public workspace route %s and allowed mode",
    (pathname) => {
      const links = walletBrowserLinks(
        `https://app.oskren.space${pathname}?mode=demo`,
      );
      expect(links).toHaveLength(2);
      for (const link of links)
        expect(destination(link.href)).toBe(
          `https://app.oskren.space${pathname}?mode=demo`,
        );
    },
  );

  it("never forwards wallet identities, session values, redirects or private rule fragments", () => {
    const links = walletBrowserLinks(
      "https://app.oskren.space/rules?session=private-session&mode=live&wallet=private-address&redirect=https%3A%2F%2Fevil.example&ref=private-ref#rule=private-rule",
    );
    for (const link of links) {
      expect(destination(link.href)).toBe(
        "https://app.oskren.space/rules?mode=live",
      );
      expect(link.href).not.toMatch(/private|evil|session|wallet|redirect/);
    }
  });

  it.each([
    "?mode=live&mode=demo",
    "?mode=other",
    "?mode=LIVE",
    "?mode=live%26session%3Dprivate",
    "?redirect=https://evil.example",
    "#rule=private",
  ])("omits unknown or ambiguous navigation data: %s", (suffix) => {
    for (const link of walletBrowserLinks(
      `https://app.oskren.space/rules${suffix}`,
    ))
      expect(destination(link.href)).toBe("https://app.oskren.space/rules");
  });

  it.each([
    "http://app.oskren.space/rules",
    "http://localhost:3000/rules",
    "https://localhost/rules",
    "https://oskren.space/rules",
    "https://app.oskren.space.evil.example/rules",
    "https://evil.example/?next=https://app.oskren.space",
    "https://user:password@app.oskren.space/rules",
    "https://app.oskren.space:444/rules",
    "https://app.oskren.space/api/wallet/challenge?proof=private",
    "https://app.oskren.space/private-wallet-address",
    "//app.oskren.space/rules",
    "/rules?mode=live",
    "javascript:alert(1)",
    "data:text/html,private",
    "not a URL",
  ])("rejects noncanonical or nonpublic destinations: %s", (current) => {
    expect(walletBrowserLinks(current)).toEqual([]);
  });

  it("normalizes an ordinary workspace trailing slash without carrying other data", () => {
    const links = walletBrowserLinks(
      "https://app.oskren.space/rules/?mode=demo#anything",
    );
    for (const link of links)
      expect(destination(link.href)).toBe(
        "https://app.oskren.space/rules?mode=demo",
      );
  });
});

describe("mobile device hints", () => {
  it.each([
    "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)",
    "Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)",
    "Mozilla/5.0 (iPod touch; CPU iPhone OS 18_0 like Mac OS X)",
    "Mozilla/5.0 (Linux; Android 15; Phone)",
  ])(
    "recognizes a mobile browser without claiming wallet installation: %s",
    (ua) => {
      expect(isMobileDevice(ua)).toBe(true);
    },
  );

  it("supports iPad desktop-style user agents only with touch capability", () => {
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15) AppleWebKit/605.1";
    expect(isMobileDevice(ua, 5)).toBe(true);
    expect(isMobileDevice(ua, 0)).toBe(false);
    expect(isMobileDevice(ua, 1)).toBe(false);
  });

  it.each([
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64)",
    "Mozilla/5.0 (X11; Linux x86_64)",
    "",
  ])("does not turn desktop browsers into mobile handoffs: %s", (ua) => {
    expect(isMobileDevice(ua)).toBe(false);
  });
});
