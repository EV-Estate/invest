"use client";

// The step between a form and the request: what will be sent, in every digit, with a way back.

import { useT } from "@evinvest/i18n/react";
import { Alert, AlertDescription, Button, KeyValue, Spinner } from "@evinvest/uikit";
import { type ReactNode, useEffect, useRef } from "react";

export interface ReviewRow {
  label: string;
  value: ReactNode;
}

export function OrderReview({ title, description, rows, priceMoved, confirm, submitting, onBack, onConfirm }: { title: string; description: string; rows: ReviewRow[]; priceMoved: boolean; confirm: string; submitting: boolean; onBack: () => void; onConfirm: () => void }) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  // The button that opened this step is gone: without a new home the focus falls to the body.
  useEffect(() => heading.current?.focus(), []);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-col gap-1">
        <h3 ref={heading} tabIndex={-1} className="rounded-sm text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {title}
        </h3>
        <p className="text-sm text-ink-soft">{description}</p>
      </div>
      {priceMoved && (
        <Alert tone="warn" role="status">
          <AlertDescription>{t("invest.review.priceMoved", "The price changed while you were reviewing. Check the figures again.")}</AlertDescription>
        </Alert>
      )}
      <div className="flex flex-col gap-2 tabular-nums wrap-anywhere">
        {rows.map((row) => (
          <KeyValue key={row.label} label={row.label} value={row.value} />
        ))}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" disabled={submitting} onClick={onBack}>
          {t("ui.back", "Back")}
        </Button>
        <Button type="button" className="h-auto min-h-(--control-box) min-w-0 flex-1 shrink py-1 tabular-nums whitespace-normal wrap-anywhere" disabled={submitting} onClick={onConfirm}>
          {submitting && <Spinner aria-hidden />}
          {confirm}
        </Button>
      </div>
    </div>
  );
}
