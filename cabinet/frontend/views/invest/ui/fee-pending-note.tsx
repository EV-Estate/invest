"use client";

// One line under the Fees card: the change of terms on its way, if any.
//
// Two facts, and they are worded apart. A SCHEDULED change has a moment — the holders
// have been mailed it, and this line repeats it. One AWAITING the owners has no moment
// yet: the 24h notice is counted from their approval, so the line says "proposed" and
// names nobody's date. Anything else (`active`, `cancelled`, a word this build does not
// know) is not on its way, and the card says nothing.

import { useLocale, useT } from "@evinvest/i18n/react";

import type { FeePolicy } from "@/shared/contracts";
import { formatMoment } from "@/shared/lib/datetime";
import { basisLabel, crystallizationLabel } from "@/shared/lib/fee-terms";
import { pct } from "@/shared/lib/rate";
import { useTimeZone } from "@/shared/lib/time-zone";
import { Note } from "@/views/invest/ui/atoms";

export function FeePendingNote({ pending }: { pending: FeePolicy["pending"] }) {
  const t = useT();
  const locale = useLocale();
  // Same reason as `MarkDate`: a policy read on the server is formatted there first.
  const zone = useTimeZone();
  if (!pending || (pending.state !== "scheduled" && pending.state !== "awaiting_consilium")) return null;
  const words = {
    management: pct(pending.management_bps),
    performance: pct(pending.performance_bps),
    hurdle: pct(pending.hurdle_bps),
    basis: basisLabel(pending.basis, t),
    period: crystallizationLabel(pending.crystallization, t),
  };
  const terms = (pending.hurdle_bps > 0 ? t("admin.fees.summaryHurdle", "{management} p.a. · {performance} of the gain above {hurdle} · {basis} · {period}", words) : t("admin.fees.summary", "{management} p.a. · {performance} of the gain · {basis} · {period}", words));
  return (
    <Note tone="accent">
      {pending.state === "scheduled"
        ? t("invest.feeChangeScheduled", "Terms change on {at}: {terms}.", { at: formatMoment(pending.effective_from, locale, zone), terms })
        : t("invest.feeChangeProposed", "A change is proposed and awaits the owners: {terms}.", { terms })}
    </Note>
  );
}
