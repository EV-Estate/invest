"use client";

import { useT } from "@evinvest/i18n/react";

import { AccountPage } from "@evinvest/concierge/react";

import { signOut } from "@/features/sign-out";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { useMfeNavigate } from "@/shared/lib/use-mfe-navigate";
import { PageFrame } from "@/shared/ui/page-frame";
import { MountFailed, MountSkeleton } from "@/shared/ui/mount-frame";

/** Concierge's account page — profile, security, notifications — as this host's `/account`. */
export function AccountView() {
  const t = useT();
  const element = useConciergeElement("account");
  const onNavigate = useMfeNavigate();

  return (
    <PageFrame title={t("account.title", "Account")} description={t("account.subtitle", "Profile, identity verification and security")} width="content">
      {element.status === "loading" && <MountSkeleton />}
      {element.status === "failed" && <MountFailed message={t("account.loadFailed", "Your account did not load. Your money is not affected.")} onRetry={element.retry} />}
      {element.status === "ready" && (
        <AccountPage scriptUrl={element.entry.scriptUrl} onNavigate={onNavigate} onSignOut={signOut} platformSignOut={false} fallback={<MountSkeleton />} />
      )}
    </PageFrame>
  );
}
