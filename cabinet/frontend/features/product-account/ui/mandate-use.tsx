"use client";

import { useLocale, useT } from "@evinvest/i18n/react";

import { LimitList } from "@/features/product-account/ui/limit-list";
import type { Mandate } from "@/shared/contracts";
import { formatDay } from "@/shared/lib/datetime";
import { useTimeZone } from "@/shared/lib/time-zone";

/** The standing permission: its limits and what is used of them. */
export function MandateUse({ mandate }: { mandate: Mandate }) {
  const t = useT();
  const locale = useLocale();
  const timeZone = useTimeZone();
  return (
    <div className="flex flex-col gap-1.5 border-t border-border pt-3">
      <h3 className="text-xs font-medium text-ink">{t("account.mandate.limits", "Limits of your permission")}</h3>
      <LimitList
        limits={[
          { label: t("account.limit.perOperation", "One purchase"), cap: mandate.cap_per_op },
          { label: t("account.limit.day", "In 24 hours"), cap: mandate.cap_24h, used: mandate.used_24h },
          { label: t("account.limit.outstanding", "On hold at once"), cap: mandate.cap_outstanding, used: mandate.outstanding },
        ]}
      />
      <p className="text-xs text-ink-soft">
        {mandate.expires_at === null ? t("account.mandate.untilRevoked", "Valid until you take it back in your wallet.") : t("account.mandate.validUntil", "Valid until {date}.", { date: formatDay(mandate.expires_at, locale, timeZone) })}
      </p>
    </div>
  );
}
