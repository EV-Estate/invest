"use client";

import { type RefObject, useEffect, useRef } from "react";

/** For what replaces the control that was focused: without a new home the focus stays on
 *  the body. A reader who is somewhere else is left there. */
export function useArrivalFocus<E extends HTMLElement>(): RefObject<E | null> {
  const ref = useRef<E>(null);
  useEffect(() => {
    if (document.activeElement === document.body) ref.current?.focus();
  }, []);
  return ref;
}
