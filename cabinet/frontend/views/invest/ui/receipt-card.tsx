"use client";

// What one accepted request looks like: its status, its figures and its reference.

import { useT } from "@evinvest/i18n/react";
import { Button, Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle, KeyValue } from "@evinvest/uikit";
import type { ReactNode } from "react";

import { useArrivalFocus } from "@/shared/lib/use-arrival-focus";
import { Link } from "@/shared/ui/cabinet-link";

export function ReceiptCard({ title, description, status, rows, reference, onDone }: { title: string; description: string; status: ReactNode; rows: { label: string; value: string }[]; reference: string; onDone: () => void }) {
  const t = useT();
  const heading = useArrivalFocus<HTMLDivElement>();
  const referenceLabel = t("invest.receipt.reference", "Reference");
  return (
    <Card role="status" className="gap-3 py-4">
      <CardHeader className="px-4">
        <CardTitle ref={heading} tabIndex={-1} role="heading" aria-level={2} className="rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {title}
        </CardTitle>
        <CardDescription>{description}</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col items-start gap-2 px-4 tabular-nums wrap-anywhere">
        {status}
        {rows.map((row) => (
          <KeyValue key={row.label} className="self-stretch" label={row.label} value={row.value} />
        ))}
        <KeyValue className="self-stretch" label={referenceLabel} value={reference} copyText={reference} labels={{ copy: t("invest.receipt.copyReference", "Copy the reference"), copied: t("invest.receipt.copied", "Copied") }} />
      </CardContent>
      <CardFooter className="flex flex-wrap gap-2 px-4">
        <Button asChild variant="outline">
          <Link href="/">{t("invest.receipt.viewPortfolio", "View portfolio")}</Link>
        </Button>
        <Button type="button" variant="ghost" onClick={onDone}>
          {t("invest.receipt.newOrder", "New order")}
        </Button>
      </CardFooter>
    </Card>
  );
}
