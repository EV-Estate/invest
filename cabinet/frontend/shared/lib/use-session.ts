"use client";

// The session as components read it, from the one SessionProvider
// (`application/layout/session-provider.tsx`).
//
// The provider hands down a store, not a value. The page hydrates in pieces, and a piece
// that hydrates after the BFF has answered must still draw what the server drew: a context
// value would already have moved on by then, while the server snapshot below is read by every
// component for its own hydration.
//
// It shapes the UI only: the BFF and invest-core decide what a request may do.

import { createContext, useContext, useSyncExternalStore } from "react";

import { LOADING, type SessionState } from "@/shared/lib/session-state";

export interface SessionView {
  current(): SessionState;
  /** Moves each time the page passes from one known visitor (a user or a guest) to another. */
  visit(): number;
  subscribe(listener: () => void): () => void;
}

export const SessionContext = createContext<SessionView | null>(null);

const serverSnapshot = (): SessionState => LOADING;
const firstVisit = (): number => 0;

function useView(): SessionView {
  const view = useContext(SessionContext);
  if (view === null) throw new Error("useSession outside SessionProvider");
  return view;
}

export function useSession(): SessionState {
  const view = useView();
  return useSyncExternalStore(view.subscribe, view.current, serverSnapshot);
}

/** A `key` for what must not outlive its visitor: a form, a fetched profile. */
export function useVisit(): number {
  const view = useView();
  return useSyncExternalStore(view.subscribe, view.visit, firstVisit);
}
