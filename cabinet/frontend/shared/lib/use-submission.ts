"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";

import { closesAttempt, type Intent, intentFor, isExpired, isSameUser, type MoneyOperation } from "@/shared/lib/idempotency";
import { dropIntent, findIntent, onIntentsChanged, saveIntent } from "@/shared/lib/intent-storage";
import { currentUserId } from "@/shared/lib/session";
import { sessionUser } from "@/shared/lib/session-state";
import { useSession } from "@/shared/lib/use-session";

export interface SubmissionState {
  submitting: boolean;
  /** Why the last attempt failed; `null` after a success and while one is in flight. */
  error: unknown;
  /** The request that has no verdict yet. With no `error` and nothing in flight it is one an
   *  earlier page or another tab sent. */
  pending: Intent | null;
}

export interface SubmissionActions<T> {
  /**
   * Send one intent. The same amount keeps its key through every retry until the BFF has given
   * a verdict. Resolves `null` when it failed (see `error`), and when another attempt is still
   * in flight.
   */
  submit: (amount: string) => Promise<T | null>;
  /** Send `pending` again as it was, whatever the form's field or the limits say by now: if it
   *  went through, its amount is no longer free, and only the same request finds that out. */
  retry: () => Promise<T | null>;
  /** Forget a refusal the reader has seen. A request without a verdict stays. */
  dismiss: () => void;
}

export type Submission<T> = SubmissionState & SubmissionActions<T>;

export interface SubmissionOptions<T> {
  operation: MoneyOperation;
  service: string;
  send: (intent: Intent) => Promise<T>;
  user?: () => string | null;
  now?: () => number;
}

export interface SubmissionStore<T> extends SubmissionActions<T> {
  state: () => SubmissionState;
  subscribe: (listener: () => void) => () => void;
  /** Show what an earlier page or another tab left without a verdict, as the storage has it now. */
  restore: () => void;
  /** `restore`, now and whenever another tab changes the storage. Returns the stop. */
  watch: () => () => void;
}

const IDLE: SubmissionState = { submitting: false, error: null, pending: null };

export function createSubmission<T>({ operation, service, send, user = currentUserId, now = Date.now }: SubmissionOptions<T>): SubmissionStore<T> {
  let state = IDLE;
  const listeners = new Set<() => void>();
  const publish = (next: SubmissionState) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const stored = () => findIntent({ userId: user(), operation, service }, now());

  const run = async (intent: Intent): Promise<T | null> => {
    // Before the request: a reload while it is in flight loses the answer too.
    saveIntent(intent);
    publish({ submitting: true, error: null, pending: intent });
    try {
      const answer = await send(intent);
      dropIntent(intent);
      publish(IDLE);
      return answer;
    } catch (error) {
      const closed = closesAttempt(error);
      if (closed) dropIntent(intent);
      publish({ submitting: false, error, pending: closed ? null : intent });
      return null;
    }
  };

  const restore = () => {
    // An attempt of this form's own keeps its key until its own verdict: if another tab has
    // the answer by now, the same request returns the same answer here.
    if (state.submitting || state.error !== null || user() === null) return;
    const pending = stored();
    if (pending?.key !== state.pending?.key) publish({ ...IDLE, pending });
  };

  return {
    state: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    restore,
    watch: () => {
      restore();
      return onIntentsChanged(restore);
    },
    dismiss: () => {
      if (!state.submitting && state.error !== null && state.pending === null) publish(IDLE);
    },
    // `state` is read and set before the first `await`: two clicks can land before the
    // render that disables the button.
    submit: async (amount) => {
      if (state.submitting) return null;
      return run(intentFor(state.pending ?? stored(), { operation, service, amount, userId: user() }, now()));
    },
    retry: async () => {
      const { submitting, pending } = state;
      if (submitting || pending === null) return null;
      if (!isExpired(pending, now()) && isSameUser(pending, user())) return run(pending);
      dropIntent(pending);
      publish(IDLE);
      return null;
    },
  };
}

const idle = () => IDLE;

/** `send` has to be stable: a new one starts a new submission. */
export function useSubmission<T>(operation: MoneyOperation, service: string, send: (intent: Intent) => Promise<T>): Submission<T> {
  const store = useMemo(() => createSubmission({ operation, service, send }), [operation, service, send]);
  const state = useSyncExternalStore(store.subscribe, store.state, idle);
  const userId = sessionUser(useSession())?.userId ?? null;
  // The entry is found by its user, who may become known after the form has opened.
  useEffect(() => store.watch(), [store, userId]);
  return { ...state, submit: store.submit, retry: store.retry, dismiss: store.dismiss };
}
