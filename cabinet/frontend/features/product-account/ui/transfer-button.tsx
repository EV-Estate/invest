"use client";

import { useT } from "@evinvest/i18n/react";
import { Button } from "@evinvest/uikit";
import { ArrowLeftRight } from "lucide-react";

import { useTransfer } from "@/features/product-account/model/use-transfer";

/** Opens banking's transfer between the main account and the invest account. */
export function TransferButton() {
  const t = useT();
  const { open, waiting, problem } = useTransfer();
  return (
    <div className="flex flex-col items-start gap-1.5">
      <Button type="button" variant="outline" size="sm" className="h-auto min-h-(--control-box) max-w-full shrink py-1 whitespace-normal" disabled={waiting} onClick={() => void open()}>
        <ArrowLeftRight className="size-4" /> {waiting ? t("account.transfer.waiting", "Waiting for the transfer window…") : t("account.transfer.open", "Transfer from your main account")}
      </Button>
      <p role="status" className="text-xs text-accent-error empty:hidden">
        {problem === "failed" && t("account.transfer.failed", "The transfer page reported an error. Check your balance before you try again.")}
        {problem === "unopened" && t("account.transfer.unopened", "We couldn't open the transfer page. Open your wallet and make the transfer there.")}
      </p>
    </div>
  );
}
