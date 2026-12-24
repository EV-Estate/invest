"use client";

import { useT } from "@evinvest/i18n/react";
import { useSearchParams } from "next/navigation";

import { authErrorText } from "@/features/auth/model/auth-error";
import { AUTH_ERROR_PARAM } from "@/features/auth/model/return-page";
import { useSignInDialog } from "@/features/auth/model/use-sign-in-dialog";
import { PageNotice } from "@/shared/ui/page-notice";

/**
 * Why the sign-in that led to this page failed. For a signed-in reader too: a confirmation
 * that failed leaves the session as it was.
 */
export function AuthErrorNotice() {
  const t = useT();
  const dialog = useSignInDialog();
  const word = useSearchParams().get(AUTH_ERROR_PARAM);
  if (word === null) return null;
  return (
    <PageNotice tone="error" onClose={dialog.hide}>
      {authErrorText(word, t)}
    </PageNotice>
  );
}
