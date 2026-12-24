"use client";

import { AccountChip as ConciergeChip } from "@evinvest/concierge/react";
import { useLocale, useT } from "@evinvest/i18n/react";
import { AccountMenu } from "@evinvest/uikit";

import { documentPath } from "@/shared/config/base-path";
import type { SessionUser } from "@/shared/contracts/admin";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { useMfeNavigate } from "@/shared/lib/use-mfe-navigate";

/**
 * The platform's account chip in host mode: the cabinet has its own session, so it says who
 * is signed in, routes the chip's links and owns Sign out. The kit's menu stands in while
 * the bundle loads, and for good when it cannot, so the way out never depends on evinvest.ltd.
 */
export function AccountChip({ user, switchHref, onSignOut }: { user: SessionUser; switchHref: string; onSignOut: () => Promise<void> }) {
  const t = useT();
  const locale = useLocale();
  const onNavigate = useMfeNavigate();
  const element = useConciergeElement("accountChip");
  const profileHref = documentPath(locale, "/account");

  const fallback = (
    <AccountMenu
      account={{ kind: "signedIn", name: user.username ?? null, handle: user.email, manage: profileHref, connections: [] }}
      switchHref={switchHref}
      onSignOut={() => void onSignOut()}
      labels={{ trigger: t("nav.account", "Account"), manage: t("nav.account", "Account"), switchAccount: t("nav.switchAccount", "Switch account"), signOut: t("nav.signOut", "Sign out") }}
    />
  );
  if (element.status !== "ready") return fallback;
  return (
    <ConciergeChip
      scriptUrl={element.entry.scriptUrl}
      host={{ name: user.username, email: user.email, profileHref, switchHref }}
      onNavigate={onNavigate}
      onSignOut={onSignOut}
      // `signOut` goes to concierge's confirm page itself: the wrapper would come back to `/`,
      // which on this host is the landing.
      platformSignOut={false}
      fallback={fallback}
    />
  );
}
