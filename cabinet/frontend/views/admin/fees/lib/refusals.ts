// invest-core's refusals of an owner-level fee change, in the reader's language. The code says
// what kind of refusal it is, and the act and the change say which one: the same code means
// different things to a withdrawal and to a waiver. Anything else returns `null`, and the
// caller shows the hub's own sentence.

import type { Translate } from "@evinvest/i18n";

import type { FeePolicyChange } from "@/shared/contracts/admin";
import { RequestError } from "@/shared/lib/api-client";

export type FeeAct = { kind: "schedule" } | { kind: "withdraw" | "waive"; change: FeePolicyChange };

/** The change needs a sign-in confirmed in the last ~100 s before it can be put to the owners
 *  in the requester's name. */
export const isReauthRequired = (error: unknown): boolean => error instanceof RequestError && error.apiCode === "reauth_required";

const byOwners = (act: FeeAct): boolean => act.kind !== "schedule" && act.change.requirement === "owner_consilium";

/** The plain-language sentence for a known refusal, or `null`. */
export function feeRefusal(error: unknown, act: FeeAct, t: Translate): string | null {
  if (!(error instanceof RequestError)) return null;
  switch (error.apiCode) {
    case "account_pending":
      return t("admin.fees.err.accountUnknown", "Your account has not reached invest's list of users yet, so the owners cannot be asked in your name. Try again in a few minutes.");
    case "not_enough_owners":
      return t("admin.fees.err.notEnoughOwners", "This change was not put to the owners: without you, too few active owners are left to decide it. The fund keeps its current terms.");
    case "forbidden":
      if (act.kind === "waive") return t("admin.fees.notices.err.forbidden", "Only the person who requested this change can take responsibility for it.");
      return act.kind === "withdraw" && byOwners(act) ? t("admin.fees.err.ownersRequesterOnly", "Only the person who requested this change can withdraw it, because the owners decide it.") : null;
    case "failed_precondition":
      return act.kind === "waive" && byOwners(act) ? t("admin.fees.err.ownersNoWaiver", "The owners decided this change, so its holders' notices cannot be waived. Withdraw the change instead.") : null;
    default:
      return null;
  }
}
