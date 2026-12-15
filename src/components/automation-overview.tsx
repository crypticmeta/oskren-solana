"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { ArrowRight, TriangleAlert } from "lucide-react";
import { jsonRequest } from "@/client/use-workspace";
import type { AutomationRuntime } from "@/core/automation";
import { time } from "@/client/format";

export function AutomationOverview({
  accountId,
  executionMode = "paper",
}: {
  accountId: string;
  executionMode?: "paper" | "wallet";
}) {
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
          strategies: { runtime: AutomationRuntime }[];
        }>(`/api/automations?mode=${executionMode}`, {
          signal: AbortSignal.any([
            controller.signal,
            AbortSignal.timeout(10000),
          ]),
        });
        if (controller.signal.aborted) return;
        const active = result.strategies.filter(({ runtime }) =>
          ["armed", "running", "paused"].includes(runtime.status),
        );
        const next =
          active
            .flatMap(({ runtime }) =>
              runtime.status === "running" && runtime.nextDueAt
                ? [runtime.nextDueAt]
                : [],
            )
            .sort()[0] || null;
        setSummary({
          active: active.length,
          blocked: active.filter(({ runtime }) => runtime.blockedReason).length,
          drafts: result.strategies.filter(
            ({ runtime }) => runtime.status === "draft",
          ).length,
          next,
        });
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
