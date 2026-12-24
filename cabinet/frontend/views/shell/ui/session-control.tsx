"use client";

import { useT } from "@evinvest/i18n/react";
import { Button, Skeleton } from "@evinvest/uikit";

import { AccountChip } from "@/features/account-chip";
import { useSignInDialog, useSwitchAccountHref } from "@/features/auth";
import { signOut } from "@/features/sign-out";
import { sessionUser } from "@/shared/lib/session-state";
import { useSession } from "@/shared/lib/use-session";

/** Who is signed in and the way out, or the way in. */
export function SessionControl() {
  const t = useT();
  const session = useSession();
  const dialog = useSignInDialog();
  const switchHref = useSwitchAccountHref();
  const user = sessionUser(session);

  if (user) {
    return (
      // The chip is the platform's element: a phone's touch target can only be asked for from outside.
      <div className="flex items-center justify-center max-md:min-h-11 max-md:min-w-11 max-md:[&_button]:min-h-11 max-md:[&_button]:min-w-11">
        <AccountChip user={user} switchHref={switchHref} onSignOut={signOut} />
      </div>
    );
  }
  if (session.status === "loading") return <Skeleton className="size-8.5 rounded-full" />;
  if (session.status === "unavailable") return null;
  return (
    // A guest's way in, wherever they are: the same dialog every wall opens.
    <Button type="button" variant="outline" size="sm" className="max-md:h-11" onClick={dialog.show}>
      {t("auth.wall.action", "Sign in")}
    </Button>
  );
}
