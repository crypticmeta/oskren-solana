"use client";

import { useRouter, useSearchParams } from "next/navigation";
import type { AppState } from "@/core/types";
import type { Command } from "@/client/use-workspace";
import { RuleBuilder } from "./rule-builder";
import { AutomationPanel } from "./automation-panel";

export function RuleWorkspace({
  state,
  executionMode,
  command,
  busy,
  newBasket,
  refresh,
  activate,
}: {
  state: AppState;
  executionMode: "paper" | "wallet";
  command: (
    value: Command,
    onSuccess?: (state: AppState) => void,
  ) => Promise<boolean>;
  busy: boolean;
  newBasket: () => void;
  refresh: () => Promise<unknown>;
  activate: (plan: AppState["plans"][number]) => void;
}) {
  const params = useSearchParams();
  const router = useRouter();
  const graph = params.get("surface") !== "actions";
  function select(surface: "actions" | "graph") {
    const next = new URLSearchParams(params.toString());
    next.set("surface", surface);
    if (surface === "actions")
      for (const key of ["edit", "copy", "template", "rule", "flow"])
        next.delete(key);
    router.replace(`/rules?${next.toString()}`, { scroll: false });
  }
  return (
    <>
      <div className="rule-surface-heading">
        {!graph && (
          <div>
            <h1>Rule builder</h1>
            <p>Choose an action, then define when it runs.</p>
          </div>
        )}
        <div className="segmented" role="group" aria-label="Rule editor">
          <button
            type="button"
            className={graph ? "selected" : ""}
            aria-pressed={graph}
            onClick={() => select("graph")}
          >
            Visual editor
          </button>
          <button
            type="button"
            className={!graph ? "selected" : ""}
            aria-pressed={!graph}
            onClick={() => select("actions")}
          >
            Automations
          </button>
        </div>
      </div>
      {graph ? (
        <RuleBuilder
          state={state}
          command={command}
          busy={busy}
          executionMode={executionMode}
          newBasket={newBasket}
          activate={activate}
        />
      ) : (
        <AutomationPanel
          state={state}
          executionMode={executionMode}
          view="builder"
          refresh={refresh}
        />
      )}
    </>
  );
}
