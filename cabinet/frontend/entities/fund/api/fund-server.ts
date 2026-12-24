import "server-only";

import { bffRead, type ServerRead } from "@/shared/api/server/bff";
import type { AccruedFees, Allocation, AllocationList, FeePolicy, FundNav, PositionList, RedemptionList } from "@/shared/contracts";
import { allocationListSchema, allocationSchema, feePolicySchema, fundNavSchema } from "@/shared/contracts/admin";
import { accruedFeesSchema, positionListSchema, redemptionListSchema } from "@/shared/contracts/funds";

// The fund reads for server components — the same paths `fund-client.ts` asks from the
// browser, so each answer can seed its resource directly. A blank service is no read at
// all, as there: the BFF would only answer it with a 400.

const query = (service: string) => `service=${encodeURIComponent(service)}`;
const named = (service: string) => service.trim().length > 0;

export function readAllocations(): Promise<ServerRead<AllocationList> | null> {
  return bffRead("/api/allocations", allocationListSchema);
}

export function readPositions(): Promise<ServerRead<PositionList> | null> {
  return bffRead("/api/funds/positions", positionListSchema);
}

/** `null` too when there is a second page: the browser reads the list to its end, and a seed
 *  must not stand for more than it holds. */
export async function readRedemptions(): Promise<ServerRead<RedemptionList> | null> {
  const read = await bffRead("/api/funds/redemptions?limit=200", redemptionListSchema);
  return read?.data.next_cursor === null ? read : null;
}

export async function readAllocation(service: string): Promise<ServerRead<Allocation> | null> {
  return named(service) ? bffRead(`/api/allocations/detail?${query(service)}`, allocationSchema) : null;
}

export async function readFundNav(service: string): Promise<ServerRead<FundNav> | null> {
  return named(service) ? bffRead(`/api/funds/nav?${query(service)}`, fundNavSchema) : null;
}

export async function readFeePolicy(service: string): Promise<ServerRead<FeePolicy> | null> {
  return named(service) ? bffRead(`/api/funds/fee-policy?${query(service)}`, feePolicySchema) : null;
}

export async function readAccruedFees(service: string): Promise<ServerRead<AccruedFees> | null> {
  return named(service) ? bffRead(`/api/funds/accrued-fees?${query(service)}`, accruedFeesSchema) : null;
}
