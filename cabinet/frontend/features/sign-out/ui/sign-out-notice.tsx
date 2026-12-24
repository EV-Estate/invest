"use client";

import { useT } from "@evinvest/i18n/react";
import { Alert, AlertDescription } from "@evinvest/uikit";
import { TriangleAlert } from "lucide-react";
import { useSyncExternalStore } from "react";

import { onSignOutFailed, signOutFailed } from "@/features/sign-out/model/sign-out";
import { useSession } from "@/shared/lib/use-session";

const notOnServer = () => false;

/** Says that a sign-out did not happen, wherever in the cabinet it was asked for. */
export function SignOutNotice() {
  const t = useT();
  const failed = useSyncExternalStore(onSignOutFailed, signOutFailed, notOnServer);
  // The session may still end later, from another tab.
  const { status } = useSession();
  if (!failed || status === "guest") return null;
  return (
    <Alert tone="error">
      <TriangleAlert className="size-4" />
      <AlertDescription>{t("auth.signOutFailed", "We couldn't sign you out. Please try again.")}</AlertDescription>
    </Alert>
  );
}
