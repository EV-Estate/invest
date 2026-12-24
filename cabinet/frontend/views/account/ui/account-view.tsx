"use client";

import { useT } from "@evinvest/i18n/react";

import { AccountPage } from "@evinvest/concierge/react";

import { Skeleton } from "@evinvest/uikit";

import { signOut } from "@/features/sign-out";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { useMfeNavigate } from "@/shared/lib/use-mfe-navigate";
import { PageFrame } from "@/shared/ui/page-frame";
import { ResourceError } from "@/shared/ui/resource-error";

/** Concierge's account page — profile, security, notifications — as this host's `/account`. */
export function AccountView() {
  const t = useT();
  const element = useConciergeElement("account");
  const onNavigate = useMfeNavigate();

  return (
    <PageFrame title={t("account.title", "Account")} width="content">
      {element.status === "loading" && <Skeleton className="h-96 w-full" />}
      {element.status === "failed" && <ResourceError message={t("account.unavailable", "Your account settings could not be loaded. Reload the page to try again.")} />}
      {element.status === "ready" && (
        <AccountPage scriptUrl={element.entry.scriptUrl} onNavigate={onNavigate} onSignOut={signOut} platformSignOut={false} fallback={<Skeleton className="h-96 w-full" />} />
      )}
    </PageFrame>
  );
}
