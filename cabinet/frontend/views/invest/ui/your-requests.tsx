"use client";

// What the caller has asked of this product: subscriptions in flight and the latest
// redemptions with their status. A queued redemption can be taken back here.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Button, Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemTitle, Spinner } from "@evinvest/uikit";
import { X } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { isOpenStatus, redemptionStatus, subscriptionStatus } from "@/entities/fund/lib/operation-status";
import { cancelRedemption, subscriptionsResource } from "@/entities/fund/model/fund-resource";
import { OperationStatusBadge } from "@/entities/fund/ui/operation-status-badge";
import type { Redemption, RedemptionList } from "@/shared/contracts";
import { errorMessage, refusalText } from "@/shared/lib/api-client";
import { type Read, useResource } from "@/shared/lib/resource";
import { TipAnchor } from "@/shared/tips";
import { Link } from "@/shared/ui/cabinet-link";
import { Panel } from "@/shared/ui/panel";
import { ResourceError } from "@/shared/ui/resource-error";
import { formatUnits, formatUsdt, pluralCount } from "@/views/invest/lib/format";
import { shownRedemptions } from "@/views/invest/lib/own-requests";

/** Shown for what it finds, and for a read that failed: silence would say that nothing is queued. */
export function YourRequests({ service, redemptions }: { service: string; redemptions: Read<RedemptionList> }) {
  const t = useT();
  const subscriptions = useResource(subscriptionsResource);
  const pending = subscriptions.data?.subscriptions.filter((s) => s.service === service && isOpenStatus(subscriptionStatus(s.state))) ?? [];
  const all = redemptions.data?.redemptions.filter((r) => r.service === service) ?? [];
  const own = shownRedemptions(all);
  const failed = [subscriptions, redemptions].find((read) => read.data === undefined && read.error !== null);
  if (!failed && pending.length === 0 && own.length === 0) return null;

  return (
    <Panel
      title={
        <>
          {t("invest.yourRequests", "Your requests")}
          <TipAnchor anchor="invest.activity.status" />
        </>
      }
    >
      {failed && <ResourceError error={failed.error} onRetry={() => void failed.refresh()} retrying={failed.isValidating} />}
      <Rows pending={pending} redemptions={own} />
      {own.length < all.length && (
        <Link href="/statement" className="inline-flex min-h-11 items-center self-start rounded-control text-sm font-medium text-primary-ink underline-offset-2 outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring lg:min-h-0">
          {t("invest.request.older", "Older requests are in the statement")}
        </Link>
      )}
    </Panel>
  );
}

function Rows({ pending, redemptions }: { pending: { id: string; cash: Parameters<typeof formatUsdt>[0] }[]; redemptions: Redemption[] }) {
  const t = useT();
  const locale = useLocale();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<unknown>(null);
  const [cancelled, setCancelled] = useState<string | null>(null);
  const outcome = useRef<HTMLParagraphElement>(null);
  // The button that was pressed leaves with the queued status.
  useEffect(() => {
    if (cancelled !== null) outcome.current?.focus();
  }, [cancelled]);

  const cancel = async (id: string) => {
    if (busy !== null) return;
    setBusy(id);
    setError(null);
    try {
      await cancelRedemption(id);
      setCancelled(id);
    } catch (e) {
      // The error itself: `errorMessage` resolves its `code` in the reader's locale.
      setError(e);
    } finally {
      setBusy(null);
    }
  };

  return (
    <>
      {/* Both stay in the tree: a live region that arrives with its text is not announced. */}
      <p role="alert" className={error ? "text-xs text-accent-error" : "sr-only"}>
        {error ? errorMessage(error, t) : null}
      </p>
      <p ref={outcome} role="status" tabIndex={-1} className={cancelled !== null ? "rounded-sm text-xs text-ink-soft outline-none focus-visible:ring-2 focus-visible:ring-ring" : "sr-only"}>
        {cancelled !== null && t("invest.request.cancelled", "Redemption cancelled.")}
      </p>
      <ItemGroup className="gap-2">
        {pending.map((s) => (
          <Item key={s.id} variant="outline" size="sm" className="flex-wrap">
            {/* Below this the actions take their own line instead of squeezing the text into a ribbon. */}
            <ItemContent className="min-w-48">
              <ItemTitle>{t("invest.request.subscription", "Subscription")}</ItemTitle>
              <ItemDescription className="line-clamp-none tabular-nums wrap-anywhere">
                {formatUsdt(s.cash, locale)} USDT · {t("dash.pendingSubscriptionHint", "Cash is on hold. Units are being minted.")}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <OperationStatusBadge status="pending" />
            </ItemActions>
          </Item>
        ))}
        {redemptions.map((r) => (
          <Item key={r.id} variant="outline" size="sm" className="flex-wrap">
            <ItemContent className="min-w-48">
              <ItemTitle>{t("invest.request.redemption", "Redemption")}</ItemTitle>
              <ItemDescription className="line-clamp-none tabular-nums wrap-anywhere">
                {t("dash.unitsAmount", "{n, plural, one {{units} unit} other {{units} units}}", { n: pluralCount(r.units), units: formatUnits(r.units, locale) })}
                {r.cash !== null && ` · ${formatUsdt(r.cash, locale)} USDT`}
                {r.state === "queued" && ` · ${t("invest.reservedPricedAtSettle", "reserved, priced at settle")}`}
                {r.failure_reason !== "" && ` · ${refusalText(r.failure_reason, t) ?? ""}`}
              </ItemDescription>
            </ItemContent>
            <ItemActions>
              <OperationStatusBadge status={redemptionStatus(r.state)} />
              {r.state === "queued" && (
                <>
                  <Button type="button" variant="outline" size="sm" className="max-md:h-11 aria-disabled:opacity-50" aria-disabled={busy === r.id} onClick={() => void cancel(r.id)}>
                    {busy === r.id ? <Spinner className="size-3" aria-hidden /> : <X className="size-3" />}
                    {t("ui.cancel", "Cancel")}
                  </Button>
                  <TipAnchor anchor="invest.activity.cancel" />
                </>
              )}
            </ItemActions>
          </Item>
        ))}
      </ItemGroup>
    </>
  );
}
