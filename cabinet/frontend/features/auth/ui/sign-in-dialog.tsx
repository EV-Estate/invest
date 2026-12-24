"use client";

import { useT } from "@evinvest/i18n/react";

import { rpLoginHref } from "@evinvest/concierge";
import { SignInDialog as ConciergeSignIn } from "@evinvest/concierge/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";

import { buttonVariants } from "@evinvest/uikit";

import { forgetReturnPage, rememberReturnPage, returnPageOf } from "@/features/auth/model/return-page";
import { useSignInDialog } from "@/features/auth/model/use-sign-in-dialog";
import { BASE_PATH, apiPath } from "@/shared/config/base-path";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { useSession } from "@/shared/lib/use-session";

// The invest BFF's RP login: concierge `authorize` → `code` → its callback, which mints
// the invest session cookie. Silent once the evinvest.ltd session exists.
const RP_LOGIN = apiPath("/api/auth/login");

/**
 * Concierge's sign-in element over the dimmed cabinet. The element draws its own backdrop
 * and traps focus; the registry is read only on the first open.
 */
export function SignInDialog() {
  const t = useT();
  const dialog = useSignInDialog();
  const params = useSearchParams();
  // Signing in from another tab leaves nothing to ask for in this one.
  const session = useSession();
  const open = dialog.open && session.status !== "active";
  const element = useConciergeElement("signIn", open);
  const pathname = usePathname();
  const page = returnPageOf(pathname, params);
  const loginHref = rpLoginHref(page, RP_LOGIN);

  // Google and GitHub are buttons inside the element, so the page is kept while it is open.
  useEffect(() => {
    if (!open) return;
    rememberReturnPage(page);
    return forgetReturnPage;
  }, [open, page]);

  // Shown while the bundle loads and for good if it fails: the RP login works without
  // the element, it just takes the full concierge page instead of the dialog.
  const fallback = open ? (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-background/80">
      <a href={loginHref} onClick={forgetReturnPage} className={buttonVariants()}>
        {t("auth.continue", "Continue to sign in")}
      </a>
    </div>
  ) : null;

  // Ready only after the registry read in an effect, so `window` below is the browser's.
  if (element.status !== "ready") return fallback;
  return (
    <ConciergeSignIn
      scriptUrl={element.entry.scriptUrl}
      open={open}
      onOpenChange={(next) => !next && dialog.hide()}
      onSignedIn={() => {
        forgetReturnPage();
        window.location.assign(loginHref);
      }}
      // An OAuth round trip (Google, GitHub) leaves for evinvest.ltd and comes back to the
      // cabinet's root: concierge takes a `returnTo` only when its path is byte for byte one
      // of the `invest` scope's `return_paths`, and the RP login is not among them. From the
      // root, `SignInReturn` goes on through it to the page the dialog was opened on.
      returnTo={`${window.location.origin}${BASE_PATH}`}
      fallback={fallback}
    />
  );
}
