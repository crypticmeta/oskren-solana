"use client";

import {
  useLayoutEffect,
  useRef,
  type Dispatch,
  type SetStateAction,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";
import {
  resolveExecutionMode,
  withoutModeIntent,
  type ExecutionMode,
} from "@/client/execution-mode-intent";
import type { Command } from "@/client/use-workspace";

export type ModeSelection = {
  ownerId: string | null;
  mode: ExecutionMode;
  ready: boolean;
};

/** Isolate URL reads so the persistent workspace does not suspend on navigation. */
export function ExecutionModeNavigation({
  ownerId,
  marketMode,
  command,
  selection,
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
  const generation = useRef(0);
  const previous = useRef<{ ownerId: string; mode: ExecutionMode } | null>(
    null,
  );

  useLayoutEffect(() => {
    if (selection.ready && selection.ownerId) {
      previous.current = { ownerId: selection.ownerId, mode: selection.mode };
    }
  }, [selection]);

  useLayoutEffect(() => {
    if (!ownerId) return;
    let mounted = true;
    const apply = () => {
      const at = ++generation.current;
      const key = `oskren-mode:${ownerId}`;
      const currentVisit = previous.current?.ownerId === ownerId;
      let stored: string | null = currentVisit ? previous.current!.mode : null;
      if (!currentVisit) {
        try {
          stored = sessionStorage.getItem(key);
        } catch {
          // The explicit visit still works when browser storage is unavailable.
        }
      }
      const mode = resolveExecutionMode({
        search: window.location.search,
        hash: window.location.hash,
        stored,
      });
      const publish = (value: ExecutionMode, ready: boolean) => {
        if (!mounted || generation.current !== at) return;
        setSelection((current) =>
          current.ownerId === ownerId &&
          current.mode === value &&
          current.ready === ready
            ? current
            : { ownerId, mode: value, ready },
        );
      };
      const commit = (value: ExecutionMode) => {
        if (!mounted || generation.current !== at) return;
        previous.current = { ownerId, mode: value };
        try {
          sessionStorage.setItem(key, value);
        } catch {
          // Keep the current selection for this visit.
        }
        publish(value, true);
        if (searchParams.has("mode")) {
          // Next copies its history internals; passing __NA here bypasses its URL bridge.
          window.history.replaceState(
            null,
            "",
            withoutModeIntent(window.location.href),
          );
        }
      };
      // Legacy replay workspaces must pass the existing live-data transition
      // before Live controls appear. This neither connects nor signs a wallet.
      if (mode === "wallet" && marketMode !== "live") {
        publish(mode, false);
        void command({ type: "setMarketMode", mode: "live" }).then((ok) =>
          commit(ok ? mode : "paper"),
        );
      } else {
        commit(mode);
      }
    };
    apply();
    window.addEventListener("hashchange", apply);
    window.addEventListener("popstate", apply);
    return () => {
      mounted = false;
      generation.current++;
      window.removeEventListener("hashchange", apply);
      window.removeEventListener("popstate", apply);
    };
  }, [ownerId, marketMode, pathname, searchParams, command, setSelection]);

  return null;
}
