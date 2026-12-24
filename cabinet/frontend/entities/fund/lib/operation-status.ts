// Where a money request stands, in the words the reader sees. The wire has two vocabularies
// (a subscription's saga, a redemption's queue); this is the one the screens share.

import type { RedemptionState } from "@/shared/contracts/admin";
import type { Subscription } from "@/shared/contracts";

export type OperationStatus = "requested" | "pending" | "queued" | "settling" | "awaiting_approval" | "settled" | "failed" | "cancelled";

export function subscriptionStatus(state: Subscription["state"]): OperationStatus {
  if (state === "settled") return "settled";
  if (state === "failed") return "failed";
  return "pending";
}

/** A state this build has no word for reads as pending: nothing says it ended. */
export function redemptionStatus(state: RedemptionState | (string & {})): OperationStatus {
  switch (state) {
    case "queued":
      return "queued";
    case "settling":
      return "settling";
    case "awaiting_approval":
      return "awaiting_approval";
    case "failed":
      return "failed";
    case "cancelled":
      return "cancelled";
    case "completed":
      return "settled";
    default:
      return "pending";
  }
}

export const isOpenStatus = (status: OperationStatus): boolean => status !== "settled" && status !== "failed" && status !== "cancelled";
