"use client";

import { useT } from "@evinvest/i18n/react";
import { Alert, AlertDescription, Button } from "@evinvest/uikit";
import { Info, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";

/** A message about the whole page, above it, until the reader closes it. */
export function PageNotice({ tone, onClose, children }: { tone: "error" | "neutral"; onClose: () => void; children: ReactNode }) {
  const t = useT();
  const Icon = tone === "error" ? TriangleAlert : Info;
  return (
    <Alert tone={tone}>
      <Icon className="size-4" />
      <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
        <span className="min-w-0">{children}</span>
        <Button type="button" variant="outline" size="sm" onClick={onClose}>
          {t("ui.close", "Close")}
        </Button>
      </AlertDescription>
    </Alert>
  );
}
