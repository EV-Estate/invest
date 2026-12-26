"use client";

import { useT } from "@evinvest/i18n/react";

import { AccountPage } from "@evinvest/concierge/react";
import { ChevronRight } from "lucide-react";

import { signOut } from "@/features/sign-out";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { useMfeNavigate } from "@/shared/lib/use-mfe-navigate";
import { Link } from "@/shared/ui/cabinet-link";
import { StaggerItem } from "@/shared/ui/motion";
import { PageFrame } from "@/shared/ui/page-frame";
import { MountFailed, MountSkeleton } from "@/shared/ui/mount-frame";

/** Concierge's account page — profile, security, notifications — as this host's `/account`. */
export function AccountView() {
  const t = useT();
  const element = useConciergeElement("account");
  const onNavigate = useMfeNavigate();

  return (
    <PageFrame title={t("account.title", "Account")} description={t("account.subtitle", "Profile, identity verification and security")} width="content">
      <StaggerItem>
        <Link href="/settings" className="inline-flex items-center gap-1 rounded-sm text-sm font-medium text-primary-ink outline-none focus-visible:ring-2 focus-visible:ring-ring">
          {t("account.investNotifications", "Invest notifications")} <ChevronRight className="size-4" aria-hidden />
        </Link>
      </StaggerItem>
      {element.status === "loading" && <MountSkeleton />}
      {element.status === "failed" && <MountFailed message={t("account.loadFailed", "Your account did not load. Your money is not affected.")} onRetry={element.retry} />}
      {element.status === "ready" && (
        <AccountPage scriptUrl={element.entry.scriptUrl} onNavigate={onNavigate} onSignOut={signOut} platformSignOut={false} fallback={<MountSkeleton />} />
      )}
    </PageFrame>
  );
}
