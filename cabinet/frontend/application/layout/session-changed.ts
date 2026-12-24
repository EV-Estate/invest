"use client";

// The page reloads when another account takes over its session, and a reload explains nothing
// by itself. This mark carries the reason across it, once.

const KEY = "ev.cabinet.session-changed";

let changed: boolean | undefined;
const listeners = new Set<() => void>();

export function markSessionChanged(): void {
  try {
    window.sessionStorage.setItem(KEY, "1");
  } catch {
    // Storage blocked: the page still becomes the new account's, only without the notice.
  }
}

function take(): boolean {
  try {
    const marked = window.sessionStorage.getItem(KEY) !== null;
    window.sessionStorage.removeItem(KEY);
    return marked;
  } catch {
    return false;
  }
}

export const sessionChanged = (): boolean => (changed ??= take());

export function closeSessionChanged(): void {
  changed = false;
  for (const listener of listeners) listener();
}

export function onSessionChangedClosed(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
