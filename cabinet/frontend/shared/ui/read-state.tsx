"use client";

// One read on screen: arriving, failed, empty, or there. The figure is a function of the
// data, so a read that failed has nothing to call it with: it cannot come out as "$0.00",
// "closed", "no fee" or an empty list. A failed *refresh* keeps the value the reader
// already sees.

import type { ReactNode } from "react";

import { useT } from "@evinvest/i18n/react";
import { Button } from "@evinvest/uikit";

import { cn } from "@/shared/lib/cn";
import type { Read } from "@/shared/lib/resource";
import { Settled } from "@/shared/ui/motion";
import { ResourceError } from "@/shared/ui/resource-error";

interface ReadStateProps<T> {
  read: Read<T>;
  children: (data: T) => ReactNode;
  /** Stands in for the content, at its size. `null` where the page shows nothing until the answer. */
  skeleton: ReactNode;
  /** Only a read that answered can be empty. */
  empty?: { when: (data: T) => boolean; show: ReactNode };
  className?: string;
}

export function ReadState<T>({ read, children, skeleton, empty, className }: ReadStateProps<T>) {
  const { data, error } = read;
  return (
    <Settled loading={data === undefined && error === null} skeleton={skeleton} className={className}>
      {data !== undefined ? (
        empty?.when(data) ? (
          empty.show
        ) : (
          children(data)
        )
      ) : error !== null ? (
        <ResourceError error={error} onRetry={() => void read.refresh()} retrying={read.isValidating} />
      ) : null}
    </Settled>
  );
}

/** The same rule for one figure inside a line of text: a dash and a small retry. */
export function ReadFigure<T>({ read, children, skeletonClass = "h-3.5 w-24" }: { read: Read<T>; children: (data: T) => ReactNode; skeletonClass?: string }) {
  const t = useT();
  if (read.data !== undefined) return <>{children(read.data)}</>;
  if (read.error === null) {
    // A span and not the uikit's `Skeleton`: a figure stands in a `<p>`, where the parser
    // takes a `<div>` out of the server's HTML and hydration fails.
    return <span className={cn("inline-block animate-pulse rounded-control bg-hover align-middle", skeletonClass)} />;
  }
  return (
    <span className="inline-flex items-baseline gap-2">
      <span aria-hidden>—</span>
      <span className="sr-only">{t("status.notLoaded", "Couldn't load this")}</span>
      <Button type="button" variant="link" size="sm" className="h-auto p-0 text-xs" disabled={read.isValidating} onClick={() => void read.refresh()}>
        {t("status.tryAgain", "Try again")}
      </Button>
    </span>
  );
}
