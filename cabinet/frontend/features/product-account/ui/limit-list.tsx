"use client";

import { useLocale, useT } from "@evinvest/i18n/react";

import { formatUsdt, type Usdt } from "@/shared/lib/money";

export interface Limit {
  label: string;
  cap: Usdt;
  /** Left out where nothing counts towards the cap. */
  used?: Usdt;
}

export function LimitList({ limits }: { limits: Limit[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <dl className="flex w-full flex-col gap-1 text-xs tabular-nums">
      {limits.map(({ label, cap, used }) => (
        <div key={label} className="flex flex-wrap justify-between gap-x-3">
          <dt className="text-ink-soft">{label}</dt>
          <dd className="ml-auto text-right text-ink wrap-anywhere">
            {used === undefined
              ? t("account.limit.upTo", "up to {cap} USDT", { cap: formatUsdt(cap, locale) })
              : t("account.limit.used", "{used} of {cap} USDT", { used: formatUsdt(used, locale), cap: formatUsdt(cap, locale) })}
          </dd>
        </div>
      ))}
    </dl>
  );
}
