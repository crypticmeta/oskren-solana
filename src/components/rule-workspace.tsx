"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useState } from "react";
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
}) {
  const params = useSearchParams();
  const router = useRouter();
  const [sharedRule, setSharedRule] = useState(false);
  useEffect(() => {
    const receive = () => {
      // The graph consumes the shared hash after loading it. Keep this editor
      // selected through that URL cleanup until the user changes surfaces.
      if (new URLSearchParams(window.location.hash.slice(1)).has("rule"))
        setSharedRule(true);
    };
    receive();
    window.addEventListener("hashchange", receive);
    return () => window.removeEventListener("hashchange", receive);
  }, [params]);
  const graph =
    params.get("surface") === "graph" ||
    (!params.has("surface") &&
      (sharedRule ||
        ["edit", "copy", "template", "rule", "flow"].some((key) =>
          params.has(key),
        )));
  function select(surface: "actions" | "graph") {
    if (surface === "actions") setSharedRule(false);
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
            className={!graph ? "selected" : ""}
            aria-pressed={!graph}
            onClick={() => select("actions")}
          >
            Actions
          </button>
          <button
            type="button"
            className={graph ? "selected" : ""}
            aria-pressed={graph}
            onClick={() => select("graph")}
          >
            Visual graph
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
