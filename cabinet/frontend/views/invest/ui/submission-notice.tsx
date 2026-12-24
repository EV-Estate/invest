"use client";

import { useT } from "@evinvest/i18n/react";
import { Hourglass, RefreshCw, TriangleAlert } from "lucide-react";

import { Alert, AlertDescription, AlertTitle, Button, Spinner } from "@evinvest/uikit";

import { errorMessage, RequestError } from "@/shared/lib/api-client";
import type { SubmissionState } from "@/shared/lib/use-submission";
import { Link } from "@/shared/ui/cabinet-link";

/** Refusals the reader settles in the wallet, not on this form. */
const WALLET_CODES: ReadonlySet<string | null> = new Set(["insufficient_funds", "mandate_required"]);

/** Whether the notice has something to say: a failure, or a request that has no verdict. */
export const hasNotice = ({ submitting, error, pending }: SubmissionState): boolean => !submitting && (error !== null || pending !== null);

/** Why a deal did not go through — or that nobody knows yet, with the retry that finds out. */
export function SubmissionNotice({
  title,
  asked,
  submission,
  onRetry,
}: {
  /** For a refusal. */
  title: string;
  /** What the request without a verdict asked for: the retry sends that, not the field. */
  asked: string | null;
  submission: SubmissionState;
  onRetry: () => void;
}) {
  const t = useT();
  const { submitting, error, pending } = submission;
  // Sent by an earlier page or another tab, so there is no error of this one to show.
  const earlier = error === null;
  return (
    <Alert tone={earlier ? undefined : "error"}>
      {earlier ? <Hourglass className="size-4 text-accent-warn" /> : <TriangleAlert className="size-4" />}
      <AlertTitle>{earlier ? t("invest.earlierRequest", "Your earlier request may have gone through") : pending ? t("invest.outcomeUnknown", "We don't know yet if this went through") : title}</AlertTitle>
      <AlertDescription className="space-y-2">
        {!earlier && <p>{errorMessage(error, t)}</p>}
        {pending && (
          <>
            <p className="wrap-anywhere">
              {asked} {t("invest.retryIsSafe", "Trying again sends the same request. It can't be counted twice.")}
            </p>
            <Button type="button" variant="outline" size="sm" disabled={submitting} onClick={onRetry}>
              {submitting ? <Spinner aria-hidden /> : <RefreshCw className="size-4" />} {earlier ? t("invest.checkAndRetry", "Check and try again") : t("status.tryAgain", "Try again")}
            </Button>
          </>
        )}
        {error instanceof RequestError && WALLET_CODES.has(error.apiCode) && (
          <p>
            <Link href="/wallet" className="rounded-sm font-medium text-primary-ink underline underline-offset-2 outline-none focus-visible:ring-2 focus-visible:ring-ring">
              {t("invest.openWallet", "Open your wallet")}
            </Link>
          </p>
        )}
      </AlertDescription>
    </Alert>
  );
}
