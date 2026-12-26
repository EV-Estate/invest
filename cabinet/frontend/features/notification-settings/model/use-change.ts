"use client";

import { useRef, useState } from "react";

/** One change of the settings at a time: each answer is the whole settings, and an older one
 *  arriving last would undo a newer one on the screen. */
export function useChange() {
  const busy = useRef(false);
  /** What the reader just switched, shown before the answer. */
  const [pending, setPending] = useState<{ id: string; on: boolean } | null>(null);
  const [error, setError] = useState<unknown>(null);

  const change = async (id: string, on: boolean, send: () => Promise<void>) => {
    if (busy.current) return;
    busy.current = true;
    setPending({ id, on });
    setError(null);
    try {
      await send();
    } catch (failure) {
      setError(failure);
    } finally {
      busy.current = false;
      setPending(null);
    }
  };

  return { change, error, shown: (id: string, saved: boolean) => (pending?.id === id ? pending.on : saved) };
}

export type Change = ReturnType<typeof useChange>;
