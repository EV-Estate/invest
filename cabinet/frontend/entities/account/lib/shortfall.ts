import type { Account } from "@/shared/contracts";
import { asUsdt, type Usdt } from "@/shared/lib/money";

/** What is missing on the account for `cash`; `null` when it covers it, or nobody can say. */
export function shortfall(account: Account | undefined, cash: Usdt | null): Usdt | null {
  const available = account?.balance?.available;
  return available === undefined || cash === null || cash <= available ? null : asUsdt(cash - available);
}
