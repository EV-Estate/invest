"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, type ReactNode } from "react";

import { markSessionChanged } from "@/application/layout/session-changed";
import { finishSignOut } from "@/features/sign-out";
import { adoptResources, clearResources } from "@/shared/lib/resource";
import { currentSession, onSessionChange, refreshIfStale, verifySession } from "@/shared/lib/session";
import { LOADING, sessionEffect, type KnownUser, type SessionState } from "@/shared/lib/session-state";
import { SessionContext, type SessionView } from "@/shared/lib/use-session";

/** What the components see: the store's state, once its consequences have been dealt with. */
function createView(): SessionView & { show(next: SessionState, newVisitor?: boolean): void } {
  let state = LOADING;
  let visit = 0;
  const listeners = new Set<() => void>();
  return {
    current: () => state,
    visit: () => visit,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    show(next, newVisitor = false) {
      state = next;
      if (newVisitor) visit += 1;
      for (const listener of listeners) listener();
    },
  };
}

/**
 * The one session of the page, for every component under it, and the one place that acts on
 * its changes: whose the caches are, and when what the page already holds must go.
 */
export function SessionProvider({ children }: { children: ReactNode }) {
  const router = useRouter();
  const [view] = useState(createView);

  useEffect(() => {
    const apply = (state: SessionState, from: KnownUser) => {
      const { caches, page } = sessionEffect(state, from);
      if (caches.kind === "adopt") adoptResources(caches.userId);
      else clearResources();
      if (page === "reload") {
        // Nothing of the new account is drawn beside what is left of the previous one.
        view.show(LOADING);
        markSessionChanged();
        window.location.reload();
        return;
      }
      view.show(state, page === "refresh");
      if (page === "refresh") router.refresh();
    };

    const stop = onSessionChange(apply);
    view.show(currentSession());
    void finishSignOut().then(refreshIfStale);

    // A page the browser kept whole (Back after a sign-out) heard no message meanwhile.
    const restored = (event: PageTransitionEvent) => {
      if (event.persisted) void finishSignOut().then(verifySession);
    };
    window.addEventListener("pageshow", restored);
    return () => {
      stop();
      window.removeEventListener("pageshow", restored);
    };
  }, [router, view]);

  return <SessionContext value={view}>{children}</SessionContext>;
}
