// The cabinet's contract with the invest BFF — import from `@/shared/contracts`.
//
// One zod schema per DTO of the BFF (`cabinet/backend/src/dto.rs`), and the type inferred
// from it: the BFF publishes no OpenAPI, so a DTO change there is mirrored here in the same
// change. `shared/lib/api-client.ts` parses every answer with these, so a value typed by
// one of them has the shape it says. Snake_case; 64-bit values and timestamps are strings.
// `/api/auth/session` alone is camelCase (`SessionInfo`).

export type { Account, Mandate, MandateRequest, MandateTerms } from "./account";
export type { NotificationChannel, NotificationSettings, NotificationTopic } from "./notifications";
export type { ApiErrorCode } from "./error";
export { parseApiError } from "./error";
export type {
  AccruedFees,
  FeeStatement,
  FundNavHistory,
  NavMark,
  ParticipationPoint,
  Position,
  PositionList,
  RedemptionList,
  Subscription,
  SubscriptionList,
  SubscriptionPhase,
  SubscriptionState,
} from "./funds";
export { subscriptionPhase } from "./funds";

// The catalog is served to the investor surface (`/api/allocations`, what this caller may
// see) and the console (`/api/admin/allocations`, everything) from the same DTO, so these
// live once in `./admin` and are re-exported here for the investor imports.
export type {
  Allocation,
  AllocationAccessGrant,
  AllocationAccessGrantList,
  AllocationAccessLevel,
  AllocationBacking,
  AllocationClaim,
  AllocationGrantLevel,
  AllocationIcon,
  AllocationList,
  AllocationState,
  AllocationTreasury,
  FeeAssessment,
  FeePolicy,
  FundNav,
  Redemption,
  RedemptionState,
  UnitHolderKind,
  UnitHolderRef,
  UnitHolding,
} from "./admin";
