"use client";

import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ArrowRight, TriangleAlert } from "lucide-react";
import { jsonRequest } from "@/client/use-workspace";
import type { AppState, Plan } from "@/core/types";
import type { AutomationRuntime } from "@/core/automation";
import { time } from "@/client/format";

interface OverviewStrategy {
  runtime: AutomationRuntime;
  sourcePlanId?: string;
}
export function summarizeAutomations(
  strategies: readonly OverviewStrategy[],
  plans: readonly Plan[],
  executionMode: "paper" | "wallet",
) {
  const parents = plans.filter(
    (plan) => (plan.executionMode ?? "paper") === executionMode,
  );
  const standalone = strategies.filter((strategy) => !strategy.sourcePlanId);
  const active = standalone.filter(({ runtime }) =>
    ["armed", "running", "paused"].includes(runtime.status),
  );
  const activeParents = parents.filter((plan) =>
    ["active", "paused", "triggered"].includes(plan.status),
  );
  const parentIds = new Set(parents.map((plan) => plan.id));
  // Keep orphaned allocations visible as one logical plan until workspace state refreshes.
  const orphanGroups = Map.groupBy(
    strategies.filter(
      (strategy) =>
        strategy.sourcePlanId && !parentIds.has(strategy.sourcePlanId),
    ),
    (strategy) => strategy.sourcePlanId!,
  );
  const orphanActive = [...orphanGroups.values()].filter((group) =>
    group.some(({ runtime }) =>
      ["armed", "running", "paused"].includes(runtime.status),
    ),
  );
  return {
    active: active.length + activeParents.length + orphanActive.length,
    blocked:
      active.filter(({ runtime }) => runtime.blockedReason).length +
      activeParents.filter((plan) =>
        strategies.some(
          (strategy) =>
            strategy.sourcePlanId === plan.id && strategy.runtime.blockedReason,
        ),
      ).length +
      orphanActive.filter((group) =>
        group.some(({ runtime }) => runtime.blockedReason),
      ).length,
    drafts:
      standalone.filter(({ runtime }) => runtime.status === "draft").length +
      parents.filter((plan) => plan.status === "draft").length +
      [...orphanGroups.values()].filter((group) =>
        group.every(({ runtime }) => runtime.status === "draft"),
      ).length,
    next:
      strategies
        .flatMap(({ runtime }) =>
          runtime.status === "running" && runtime.nextDueAt
            ? [runtime.nextDueAt]
            : [],
        )
        .sort()[0] || null,
  };
}

export function AutomationOverview({
  accountId,
  executionMode = "paper",
  state,
}: {
  accountId: string;
  executionMode?: "paper" | "wallet";
  state?: Pick<AppState, "plans">;
}) {
  const currentPlans = useRef(state?.plans ?? []);
  currentPlans.current = state?.plans ?? [];
  const [summary, setSummary] = useState<{
    active: number;
    blocked: number;
    drafts: number;
    next: string | null;
  } | null>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let inFlight = false;
    setSummary(null);
    setError(false);
    async function load() {
      if (inFlight) return;
      inFlight = true;
      try {
        const result = await jsonRequest<{
          strategies: OverviewStrategy[];
        }>(`/api/automations?mode=${executionMode}`, {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        });
        if (controller.signal.aborted) return;
        setSummary(
          summarizeAutomations(
            result.strategies,
            currentPlans.current,
            executionMode,
          ),
        );
        setError(false);
      } catch {
        if (!controller.signal.aborted) setError(true);
      } finally {
        inFlight = false;
      }
    }
    void load();
    const timer = window.setInterval(() => void load(), 5000);
    return () => {
      controller.abort();
      window.clearInterval(timer);
    };
  }, [accountId, executionMode]);
  if (
    (!summary && !error) ||
    (summary && !summary.active && !summary.drafts && !error)
  )
    return null;
  return (
    <section className="automation-overview" aria-label="Automation overview">
      <div>
        <strong className="automation-overview-title">Automations</strong>
        <p>
          {error
            ? "Strategy status is temporarily unavailable."
            : `${summary!.active} active or paused · ${summary!.drafts} ${summary!.drafts === 1 ? "draft" : "drafts"}${summary!.next ? ` · Next trade due ${time(summary!.next)}` : ""}`}
        </p>
        {!!summary?.blocked && (
          <p className="automation-overview-warning">
            <TriangleAlert size={16} aria-hidden="true" />
            {summary.blocked} waiting for data or execution recovery
          </p>
        )}
      </div>
      <Link href="/plans">
        View plans <ArrowRight size={16} aria-hidden="true" />
      </Link>
    </section>
  );
}
