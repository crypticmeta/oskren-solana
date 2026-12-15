"use client";

import { useLayoutEffect, type Dispatch, type SetStateAction } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  withoutModeIntent,
  type ExecutionMode,
} from "@/client/execution-mode-intent";
import type { Command } from "@/client/use-workspace";
export type ModeSelection = {
  ownerId: string | null;
  mode: ExecutionMode;
  ready: boolean;
};

/** Old mode links remain readable, but no longer select a simulated workspace. */
export function ExecutionModeNavigation({
  ownerId,
  setSelection,
}: {
  ownerId?: string;
  marketMode?: "live" | "replay";
  command: (command: Command) => Promise<boolean>;
  selection: ModeSelection;
  setSelection: Dispatch<SetStateAction<ModeSelection>>;
}) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  useLayoutEffect(() => {
    if (!ownerId) return;
    setSelection((current) =>
      current.ownerId === ownerId && current.mode === "wallet" && current.ready
        ? current
        : { ownerId, mode: "wallet", ready: true },
    );
    if (searchParams.has("mode"))
      window.history.replaceState(
        null,
        "",
        withoutModeIntent(window.location.href),
      );
  }, [ownerId, pathname, searchParams, setSelection]);
  return null;
}
