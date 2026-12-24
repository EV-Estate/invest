"use client";

import { useT } from "@evinvest/i18n/react";
import { Button, Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@evinvest/uikit";
import { useState } from "react";

import { refreshSession } from "@/shared/lib/session";

/** The session could not be read. The person is still signed in, so it offers a retry, not a sign-in. */
export function UnavailableScreen() {
  const t = useT();
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    await refreshSession();
    setRetrying(false);
  };
  return (
    <Empty className="m-4 min-h-[60dvh] sm:m-8">
      <EmptyHeader>
        <EmptyTitle>{t("auth.unavailable.title", "Sign-in is unavailable right now")}</EmptyTitle>
        <EmptyDescription>{t("auth.unavailable.desc", "You are still signed in. Try again in a minute.")}</EmptyDescription>
      </EmptyHeader>
      <EmptyContent>
        <Button type="button" disabled={retrying} onClick={() => void retry()}>
          {t("status.tryAgain", "Try again")}
        </Button>
      </EmptyContent>
    </Empty>
  );
}
