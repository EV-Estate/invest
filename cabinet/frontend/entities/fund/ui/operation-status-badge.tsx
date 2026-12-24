"use client";

import type { Translate } from "@evinvest/i18n";
import { useT } from "@evinvest/i18n/react";
import { Badge, Spinner } from "@evinvest/uikit";

import type { OperationStatus } from "@/entities/fund/lib/operation-status";

const TONE = {
  requested: "info",
  pending: "info",
  queued: "warn",
  settling: "info",
  awaiting_approval: "warn",
  settled: "positive",
  failed: "error",
  cancelled: "neutral",
} as const;

export const operationStatusWords = (t: Translate): Readonly<Record<OperationStatus, string>> => ({
  requested: t("status.op.requested", "Requested"),
  pending: t("status.op.pending", "Pending"),
  queued: t("status.op.queued", "Queued"),
  settling: t("status.op.settling", "Settling"),
  awaiting_approval: t("status.op.awaitingApproval", "Awaiting approval"),
  settled: t("status.op.settled", "Settled"),
  failed: t("status.op.failed", "Failed"),
  cancelled: t("status.op.cancelled", "Cancelled"),
});

export function OperationStatusBadge({ status }: { status: OperationStatus }) {
  const t = useT();
  return (
    <Badge tone={TONE[status]}>
      {(status === "requested" || status === "settling") && <Spinner className="size-3" aria-hidden />}
      {operationStatusWords(t)[status]}
    </Badge>
  );
}
