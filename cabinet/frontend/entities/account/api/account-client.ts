// Browser → BFF client of the account that pays for a product.

import type { Account, MandateRequest } from "@/shared/contracts";
import { accountSchema, mandateRequestSchema } from "@/shared/contracts/account";
import { getJson, postJson, RequestError } from "@/shared/lib/api-client";

/** The general words for `money_unavailable` speak of a purchase that was closed. Here nothing
 *  was bought and nothing moved. */
async function inOwnWords<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (error instanceof RequestError && error.apiCode === "money_unavailable") throw new RequestError(error.message, error.status, "err.accountUnavailable", error.body, error.apiCode);
    throw error;
  }
}

export const fetchAccount = (service: string): Promise<Account> => inOwnWords(getJson(`/api/account?service=${encodeURIComponent(service)}`, accountSchema));

/** Asks for the mandate of the invest account; invest asks for no other. It moves nothing: it
 *  only makes the page where the person grants it. */
export const requestMandate = (idempotencyKey: string): Promise<MandateRequest> => inOwnWords(postJson("/api/account/mandate", { idempotency_key: idempotencyKey }, mandateRequestSchema));
