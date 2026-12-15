"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { track, trackPage } from "@/client/analytics";

export function Analytics() {
  const pathname = usePathname();
  useEffect(() => {
    trackPage(pathname);
  }, [pathname]);
  useEffect(() => {
    const click = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const target = event.target.closest("a,button");
      if (!target) return;
      const label = target.textContent?.trim();
      const source =
        pathname === "/landing" || window.location.hostname === "oskren.space"
          ? "landing"
          : pathname === "/rules"
            ? "rules"
            : pathname === "/plans"
              ? "plans"
              : pathname === "/activity"
                ? "activity"
                : "portfolio";
      if (label === "Connect wallet")
        track("wallet_connect_clicked", { source });
      if (label === "Visual editor" || label === "Visual graph")
        track("editor_select_clicked", { editor: "visual", source });
      if (label === "Actions" || label === "Automations")
        track("editor_select_clicked", { editor: "actions", source });
      if (
        source === "landing" &&
        [
          "Try Demo",
          "Try the Demo",
          "Open app",
          "Try this rule",
          "Open the app",
        ].includes(label || "")
      )
        track("landing_cta_clicked", { source });
      if (target instanceof HTMLAnchorElement) {
        try {
          const path = new URL(target.href).pathname;
          if (["/", "/rules", "/plans", "/activity"].includes(path))
            track("navigation_clicked", {
              source:
                path === "/rules"
                  ? "rules"
                  : path === "/plans"
                    ? "plans"
                    : path === "/activity"
                      ? "activity"
                      : "portfolio",
            });
        } catch {
          /* Invalid URLs do not produce an event. */
        }
      }
    };
    document.addEventListener("click", click);
    return () => document.removeEventListener("click", click);
  }, [pathname]);
  return null;
}
