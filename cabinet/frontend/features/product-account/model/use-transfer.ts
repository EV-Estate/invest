"use client";

import { openWalletAction, walletNavigationHref } from "@evinvest/banking";
import { useEffect, useRef, useState } from "react";

import { transferPage } from "@/entities/account/lib/wallet-pages";
import { TAG } from "@/shared/lib/cache-tags";
import { revalidateTag } from "@/shared/lib/resource";

/** `failed`: the transfer page said so. `unopened`: this browser could not open it. */
export type TransferProblem = "failed" | "unopened";

/** banking's transfer page in a popup. Its outcome is a hint: the balance is read again after
 *  every one, and only that says whether money arrived. */
export function useTransfer() {
  const [waiting, setWaiting] = useState(false);
  const [problem, setProblem] = useState<TransferProblem | null>(null);
  const controller = useRef<AbortController | null>(null);

  // Leaving the page closes a popup that would otherwise report to nobody.
  useEffect(() => () => controller.current?.abort(), []);

  const open = async () => {
    const page = transferPage();
    if (page === null) return setProblem("unopened");
    const { signal } = (controller.current = new AbortController());
    setProblem(null);
    setWaiting(true);
    const outcome = await openWalletAction(page, { signal });
    if (signal.aborted) return;
    setWaiting(false);
    revalidateTag(TAG.account);
    if (outcome.status === "blocked") {
      const href = walletNavigationHref(page);
      if (href) window.location.assign(href);
      else setProblem("unopened");
    } else if (outcome.status === "unsupported" || outcome.status === "invalid_url") setProblem("unopened");
    else if (outcome.status === "result" && outcome.result.outcome === "failed") setProblem("failed");
  };

  return { open, waiting, problem };
}
