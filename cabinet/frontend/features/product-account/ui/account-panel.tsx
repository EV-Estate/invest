"use client";

// The account beside the order form: the only money a purchase of this product can take, and
// where the cash of a redemption arrives. Not always the invest account: a product of another
// scope is paid from the account there, and then this never shows invest's balance instead.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Card, CardContent, Skeleton } from "@evinvest/uikit";

import { accountResource } from "@/entities/account/model/account-resource";
import { FundAccount } from "@/features/product-account/ui/fund-account";
import { MandateRequest } from "@/features/product-account/ui/mandate-request";
import { MandateUse } from "@/features/product-account/ui/mandate-use";
import type { Account } from "@/shared/contracts";
import { formatUsdt } from "@/shared/lib/money";
import { useResource } from "@/shared/lib/resource";
import { ReadState } from "@/shared/ui/read-state";

export function AccountPanel({ service }: { service: string }) {
  const t = useT();
  const read = useResource(accountResource, service);
  return (
    <Card className="py-4">
      <CardContent className="flex flex-col gap-3 px-4">
        <h2 className="text-sm font-semibold tracking-normal text-ink">{t("account.product.title", "Account for this product")}</h2>
        <ReadState read={read} skeleton={<Skeleton className="h-28 w-full" />}>
          {(account) => <AccountState account={account} service={service} />}
        </ReadState>
      </CardContent>
    </Card>
  );
}

function AccountState({ account, service }: { account: Account; service: string }) {
  const t = useT();
  const { account_scope: scope, mandate_state: state, balance, mandate, terms } = account;
  const own = scope === "invest";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-xs text-ink-soft">
        {own
          ? t("account.product.fromInvest", "This product is paid from your invest account, never from your main account.")
          : t("account.product.fromOther", "This product is paid from your {scope} account. The money on your invest account can't be used for it.", { scope: scope.toUpperCase() })}
      </p>
      {balance !== null ? <Balance balance={balance} /> : <p className="text-sm text-ink-soft">{hiddenBalance(state, own, t)}</p>}
      {own && (state === "required" || state === "incomplete") && <MandateRequest incomplete={state === "incomplete"} terms={terms} />}
      {!own && state === "incomplete" && <p className="text-sm text-accent-warn">{t("account.product.otherIncomplete", "The permission invest has for this account doesn't cover everything it needs to buy units for you. Invest can't ask for a new one here.")}</p>}
      <FundAccount service={service} />
      {state === "active" && mandate && <MandateUse mandate={mandate} />}
    </div>
  );
}

function hiddenBalance(state: Account["mandate_state"], own: boolean, t: ReturnType<typeof useT>): string {
  if (own) return t("account.product.balanceHidden", "We can show your balance once you grant the permission.");
  if (state === "no_access") return t("account.product.noAccess", "Invest can't see this account, so we can't show its balance or limits here.");
  return t("account.product.otherRequired", "Invest doesn't have your permission for this account and can't ask for it here, so we can't show its balance.");
}

function Balance({ balance }: { balance: NonNullable<Account["balance"]> }) {
  const t = useT();
  const locale = useLocale();
  return (
    <dl className="flex flex-wrap justify-between gap-x-6 gap-y-2 tabular-nums">
      <div className="min-w-0">
        <dt className="text-xs text-ink-soft">{t("account.product.available", "Available")}</dt>
        <dd className="text-lg font-semibold text-ink wrap-anywhere">{formatUsdt(balance.available, locale)} USDT</dd>
      </div>
      <div className="min-w-0">
        <dt className="text-xs text-ink-soft">{t("account.product.held", "On hold")}</dt>
        <dd className="text-lg text-ink-soft wrap-anywhere">{formatUsdt(balance.held, locale)} USDT</dd>
      </div>
    </dl>
  );
}
