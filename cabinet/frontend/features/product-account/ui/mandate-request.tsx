"use client";

// Asking for the permission over the invest account: why invest needs it, the limits it would get, and the way to the
// page of evinvest.ltd where the person grants it.

import { useT } from "@evinvest/i18n/react";
import { Alert, AlertDescription, AlertTitle, Button, Spinner } from "@evinvest/uikit";
import { ShieldCheck } from "lucide-react";

import { useMandateRequest } from "@/features/product-account/model/use-mandate-request";
import { type Limit, LimitList } from "@/features/product-account/ui/limit-list";
import type { MandateTerms } from "@/shared/contracts";
import { errorMessage, refusalText } from "@/shared/lib/api-client";

/** `incomplete`: a permission stands, but it does not cover everything. */
export function MandateRequest({ incomplete, terms }: { incomplete: boolean; terms: MandateTerms | null }) {
  const t = useT();
  const { ask, asking, error, foreign } = useMandateRequest();
  const problem = error !== null ? errorMessage(error, t) : foreign ? t("account.mandate.foreign", "We couldn't open the permission page safely, so we stopped. Please contact support.") : null;
  return (
    <Alert tone="warn">
      <ShieldCheck className="size-4" />
      <AlertTitle>{incomplete ? t("account.mandate.incompleteTitle", "Your permission needs an update") : t("account.mandate.requiredTitle", "Invest needs your permission")}</AlertTitle>
      <AlertDescription className="flex flex-col items-start gap-3">
        <p>
          {incomplete
            ? t("account.mandate.incompleteBody", "The permission you gave doesn't cover everything invest needs to buy units for you. Grant the new one on evinvest.ltd.")
            : t("account.mandate.requiredBody", "To buy units for you, invest has to put money on your invest account on hold. You allow this once on evinvest.ltd, within the limits below.")}
        </p>
        {terms === null ? (
          <p>{refusalText("mandate_unavailable", t)}</p>
        ) : (
          <>
            <LimitList limits={termLimits(terms, t)} />
            <Button type="button" size="sm" disabled={asking} onClick={() => void ask()}>
              {asking && <Spinner aria-hidden />}
              {t("account.mandate.grant", "Grant permission")}
            </Button>
          </>
        )}
        <p role="alert" className="text-accent-error empty:hidden">
          {problem}
        </p>
      </AlertDescription>
    </Alert>
  );
}

const termLimits = (terms: MandateTerms, t: ReturnType<typeof useT>): Limit[] => [
  { label: t("account.limit.perOperation", "One purchase"), cap: terms.cap_per_op },
  { label: t("account.limit.day", "In 24 hours"), cap: terms.cap_24h },
  { label: t("account.limit.outstanding", "On hold at once"), cap: terms.cap_outstanding },
  { label: t("account.limit.fills", "Paid to sellers in 24 hours"), cap: terms.cap_book_fill_24h },
];
