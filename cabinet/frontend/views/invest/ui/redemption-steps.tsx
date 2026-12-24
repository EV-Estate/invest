"use client";

import { useT } from "@evinvest/i18n/react";

import type { OperationStatus } from "@/entities/fund/lib/operation-status";
import { operationStatusWords } from "@/entities/fund/ui/operation-status-badge";
import { cn } from "@/shared/lib/cn";

/** The road a redemption takes, with the step it stands on. Settling and awaiting approval
 *  are still the queue's: the cash is not out yet. */
export function RedemptionSteps({ status }: { status: OperationStatus }) {
  const t = useT();
  const words = operationStatusWords(t);
  const last: OperationStatus = status === "failed" || status === "cancelled" ? status : "settled";
  const at = status === "settled" || status === last ? 2 : status === "requested" ? 0 : 1;
  return (
    <ol className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs">
      {(["requested", "queued", last] as const).map((step, i) => (
        <li key={step} aria-current={i === at ? "step" : undefined} className={cn("flex items-center gap-2", i === at ? "font-semibold text-ink" : "text-ink-soft")}>
          {i > 0 && <span aria-hidden>→</span>}
          {words[step]}
        </li>
      ))}
    </ol>
  );
}
