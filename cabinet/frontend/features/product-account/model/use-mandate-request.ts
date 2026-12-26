"use client";

import { useState } from "react";

import { requestMandate } from "@/entities/account/api/account-client";
import { isWalletPage } from "@/entities/account/lib/wallet-pages";
import { TAG } from "@/shared/lib/cache-tags";
import { revalidateTag } from "@/shared/lib/resource";

/** Asks for the mandate and leaves for the page of evinvest.ltd that grants it. */
export function useMandateRequest() {
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<unknown>(null);
  /** The page named in the answer is not the wallet's, so it was not opened. */
  const [foreign, setForeign] = useState(false);

  const ask = async () => {
    setAsking(true);
    setError(null);
    setForeign(false);
    try {
      // No key is kept for a retry: invest-core has one request per person and terms, so
      // any key gets the same page.
      const { grant_url: page } = await requestMandate(crypto.randomUUID());
      if (isWalletPage(page)) window.location.assign(page);
      else setForeign(true);
    } catch (failure) {
      setError(failure);
      // The refusal may be about a state or terms that are not the ones on the screen.
      revalidateTag(TAG.account);
    } finally {
      // Also after leaving: the browser may bring this very page back with "Back".
      setAsking(false);
    }
  };

  return { ask, asking, error, foreign };
}
