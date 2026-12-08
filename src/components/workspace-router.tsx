"use client";

import { useLayoutEffect, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { Workspace, type View } from "./workspace";

/** The shared layout keeps navigation, pending actions and fetched data mounted. */
export function WorkspaceRouter({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  useLayoutEffect(() => {
    // The route pages are empty: this persistent shell owns their visible content.
    // Reset before paint so a shorter tab cannot clamp the old screen's scroll offset.
    window.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }, [pathname]);
  const view: View | null =
    pathname === "/"
      ? "portfolio"
      : pathname === "/rules"
        ? "rules"
        : pathname === "/plans"
          ? "plans"
          : pathname === "/activity"
            ? "activity"
            : null;
  return (
    <>
      {view && <Workspace view={view} />}
      {children}
    </>
  );
}
