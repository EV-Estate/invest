"use client";

import { useT } from "@evinvest/i18n/react";
import { ExternalLink } from "lucide-react";

import { WALLET_PAGE } from "@/entities/account/lib/wallet-pages";
import { accountResource } from "@/entities/account/model/account-resource";
import { TransferButton } from "@/features/product-account/ui/transfer-button";
import { useResource } from "@/shared/lib/resource";

/** The way to fill the account that pays for `service`: the transfer for the invest account,
 *  the wallet for another one, or while nobody knows whose it is. */
export function FundAccount({ service }: { service: string }) {
  const t = useT();
  const scope = useResource(accountResource, service).data?.account_scope;
  if (scope === "invest") return <TransferButton />;
  return (
    <a href={WALLET_PAGE} className="inline-flex items-center gap-1.5 self-start rounded-sm text-sm font-medium text-primary-ink underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {t("account.openWallet", "Manage this account in your EV wallet")} <ExternalLink className="size-3.5" aria-hidden />
    </a>
  );
}
