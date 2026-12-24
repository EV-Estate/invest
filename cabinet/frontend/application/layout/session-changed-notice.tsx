"use client";

import { useT } from "@evinvest/i18n/react";
import { useSyncExternalStore } from "react";

import { closeSessionChanged, onSessionChangedClosed, sessionChanged } from "@/application/layout/session-changed";
import { sessionUser } from "@/shared/lib/session-state";
import { useSession } from "@/shared/lib/use-session";
import { PageNotice } from "@/shared/ui/page-notice";

const notOnServer = () => false;

/** Says why the page has just turned into another account's. */
export function SessionChangedNotice() {
  const t = useT();
  const changed = useSyncExternalStore(onSessionChangedClosed, sessionChanged, notOnServer);
  const user = sessionUser(useSession());
  if (!changed || !user) return null;
  return (
    <PageNotice tone="neutral" onClose={closeSessionChanged}>
      {t("auth.sessionChanged", "This page was reloaded because another account is signed in now: {account}.", { account: user.email })}
    </PageNotice>
  );
}
