"use client";

import { useT } from "@evinvest/i18n/react";
import { Button, Skeleton } from "@evinvest/uikit";

import { AccountChip } from "@/features/account-chip";
import { useSignInDialog, useSwitchAccountHref } from "@/features/auth";
import { signOut } from "@/features/sign-out";
import { sessionUser } from "@/shared/lib/session-state";
import { useSession } from "@/shared/lib/use-session";

/** The top bar's end: who is signed in and the way out, or the way in. */
export function SessionControl() {
  const t = useT();
  const session = useSession();
  const dialog = useSignInDialog();
  const switchHref = useSwitchAccountHref();
  const user = sessionUser(session);

  if (user) return <AccountChip user={user} switchHref={switchHref} onSignOut={signOut} />;
  if (session.status === "loading") return <Skeleton className="size-8.5 rounded-full" />;
  if (session.status === "unavailable") return null;
  return (
    // A guest's way in, wherever they are: the same dialog every wall opens.
    <Button type="button" variant="outline" size="sm" onClick={dialog.show}>
      {t("auth.wall.action", "Sign in")}
    </Button>
  );
}
