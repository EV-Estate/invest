"use client";

// How the cabinet's tabs tell each other that the session changed. The cookie is shared by
// every tab, what a page has learned about it is not.
//
// A message is a hint, never an authority: it carries the user id a tab has just learned (no
// token, no permission), and the tab that hears a different one asks the BFF itself.

const CHANNEL = "ev.invest.session";

export interface SessionChannel {
  /** Tell the other tabs whose session this one has just learned of; `null` for a guest. */
  post(userId: string | null): void;
  listen(onUser: (userId: string | null) => void): void;
}

/** The user id a message names, or `undefined` for anything that is not one of ours. */
export function parseSessionMessage(data: unknown): string | null | undefined {
  if (typeof data !== "object" || data === null || !("type" in data) || data.type !== "session" || !("userId" in data)) return undefined;
  return data.userId === null || (typeof data.userId === "string" && data.userId !== "") ? data.userId : undefined;
}

/** `null` on the server and in a browser without BroadcastChannel: each tab then learns on its own clock. */
export function openSessionChannel(): SessionChannel | null {
  if (typeof window === "undefined" || typeof BroadcastChannel === "undefined") return null;
  const channel = new BroadcastChannel(CHANNEL);
  return {
    post: (userId) => channel.postMessage({ type: "session", userId }),
    listen(onUser) {
      channel.onmessage = (event: MessageEvent<unknown>) => {
        const userId = parseSessionMessage(event.data);
        if (userId !== undefined) onUser(userId);
      };
    },
  };
}
