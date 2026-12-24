"use client";

// One deal of a product page: what its form holds, its submission, and what became of it.
// Held by the page and not by the form: the form closes, and a fund that stops dealing has
// none, while a request without a verdict still has to be shown and checked.

import { useAnalytics } from "@evinvest/analytics/react";
import { useState } from "react";

import { hasHoldings } from "@/entities/fund/lib/holdings";
import { positionsResource, submitRedeem, submitSubscribe } from "@/entities/fund/model/fund-resource";
import { type Redemption, type Subscription, subscriptionPhase } from "@/shared/contracts";
import type { Intent, MoneyOperation } from "@/shared/lib/idempotency";
import { type SubmissionState, useSubmission } from "@/shared/lib/use-submission";
import { recordFirstSubscription } from "@/views/invest/lib/first-subscription";

export interface Deal<T> {
  /** The form's field, as typed. */
  amount: string;
  setAmount: (amount: string) => void;
  submission: SubmissionState;
  /** What the last attempt was answered with; `null` while there is no answer. */
  done: T | null;
  /** `amount` as it goes over the wire. */
  submit: (amount: string) => Promise<T | null>;
  /** Asks again what became of the request without a verdict. */
  retry: () => Promise<T | null>;
  /** Clears an outcome the reader has seen. A request without a verdict stays. */
  dismiss: () => void;
}

const sendSubscribe = ({ service, amount, key }: Intent) => submitSubscribe({ service, amount, idempotency_key: key });
const sendRedeem = ({ service, amount, key }: Intent) => submitRedeem({ service, units: amount, idempotency_key: key });

const isAccepted = (subscription: Subscription): boolean => subscriptionPhase(subscription.state) !== "failed";

/** `accepted`: whether the answer closes the form, or leaves its amount for another try. */
function useDeal<T>(operation: MoneyOperation, service: string, send: (intent: Intent) => Promise<T>, accepted: (answer: T) => boolean): Deal<T> {
  const [amount, setAmount] = useState("");
  const [done, setDone] = useState<T | null>(null);
  const { submit, retry, dismiss, ...submission } = useSubmission(operation, service, send);

  const settle = async (attempt: () => Promise<T | null>): Promise<T | null> => {
    setDone(null);
    const answer = await attempt();
    if (answer === null) return null;
    setDone(answer);
    if (accepted(answer)) setAmount("");
    return answer;
  };

  return {
    amount,
    setAmount,
    submission,
    done,
    submit: (wire) => settle(() => submit(wire)),
    retry: () => {
      // Should the retry be refused, the reader confirms this amount again.
      if (submission.pending) setAmount(submission.pending.amount);
      return settle(retry);
    },
    dismiss: () => {
      setDone(null);
      dismiss();
    },
  };
}

export function useSubscribeDeal(service: string): Deal<Subscription> {
  const deal = useDeal("subscribe", service, sendSubscribe, isAccepted);
  const capture = useAnalytics();

  const recorded = async (attempt: () => Promise<Subscription | null>): Promise<Subscription | null> => {
    // Read BEFORE the submit: the mutation refreshes the positions, and afterwards the
    // holding this subscription just opened would be the "previous" one.
    const held = hasHoldings(positionsResource.peek());
    const receipt = await attempt();
    if (receipt !== null && isAccepted(receipt)) recordFirstSubscription(capture, service, held);
    return receipt;
  };

  return { ...deal, submit: (wire) => recorded(() => deal.submit(wire)), retry: () => recorded(deal.retry) };
}

export const useRedeemDeal = (service: string): Deal<Redemption> => useDeal("redeem", service, sendRedeem, () => true);
