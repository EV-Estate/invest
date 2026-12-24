"use client";

// Workaround for @evinvest/uikit 0.40.1: `TabsList` moves its roving tabindex on the arrow
// keys (primitives/use-roving-focus) but never focuses or selects the tab, so only the first
// one is reachable from the keyboard. Remove once the kit does both.

import { TabsList } from "@evinvest/uikit";
import type { ComponentProps, FocusEvent, KeyboardEvent } from "react";

const DESTINATION: Partial<Record<string, (at: number, count: number) => number>> = {
  ArrowRight: (at, count) => (at + 1) % count,
  ArrowLeft: (at, count) => (at - 1 + count) % count,
  Home: () => 0,
  End: (_at, count) => count - 1,
};

export function CabinetTabsList(props: ComponentProps<typeof TabsList>) {
  const onKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    const tabs = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="tab"]:not(:disabled)')];
    const at = tabs.findIndex((tab) => tab === event.target);
    const move = DESTINATION[event.key];
    if (at < 0 || move === undefined) return;
    event.preventDefault();
    // The kit's own handler would move its tabindex one step past the tab focused here.
    event.stopPropagation();
    const to = tabs[move(at, tabs.length)];
    to?.focus();
    to?.click();
  };
  // The kit's tabindex starts on the first tab whichever one is selected: a keyboard entering
  // the list is taken on to the selected one.
  const onFocus = (event: FocusEvent<HTMLDivElement>) => {
    if (event.currentTarget.contains(event.relatedTarget) || !event.target.matches(":focus-visible")) return;
    event.currentTarget.querySelector<HTMLButtonElement>('[role="tab"][aria-selected="true"]')?.focus();
  };
  return <TabsList {...props} onKeyDownCapture={onKeyDownCapture} onFocus={onFocus} />;
}
