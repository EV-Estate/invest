"use client";

import { useT } from "@evinvest/i18n/react";

import { SignInDialog as ConciergeSignIn } from "@evinvest/concierge/react";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useEffectEvent } from "react";

import { buttonVariants, Dialog, DialogClose, DialogContent, DialogTitle } from "@evinvest/uikit";

import { loginHref } from "@/features/auth/model/login-href";
import { forgetReturnPage, rememberReturnPage, returnPageOf } from "@/features/auth/model/return-page";
import { useSignInDialog } from "@/features/auth/model/use-sign-in-dialog";
import { BASE_PATH } from "@/shared/config/base-path";
import { useConciergeElement } from "@/shared/lib/platform-mfe";
import { sessionUser } from "@/shared/lib/session-state";
import { useSession } from "@/shared/lib/use-session";

/**
 * Concierge's sign-in element over the dimmed cabinet. The element draws its own backdrop
 * and traps focus; the registry is read only on the first open.
 */
export function SignInDialog() {
  const t = useT();
  const dialog = useSignInDialog();
  const params = useSearchParams();
  const session = useSession();
  const signedIn = sessionUser(session) !== null;
  // `/login` asks for the dialog without knowing who is there, so it waits for the BFF's answer
  // rather than flash at a signed-in reader.
  const open = dialog.open && !signedIn && session.status !== "loading";
  const element = useConciergeElement("signIn", open);
  const pathname = usePathname();
  const page = returnPageOf(pathname, params);
  const login = loginHref(page);

  // Left in the URL, the request would open the dialog again after a sign-out.
  const withdraw = useEffectEvent(dialog.withdraw);
  const answered = dialog.open && signedIn;
  useEffect(() => {
    if (answered) withdraw();
  }, [answered]);

  // Google and GitHub are buttons inside the element, so the page is kept while it is open.
  useEffect(() => {
    if (!open) return;
    rememberReturnPage(page);
    return forgetReturnPage;
  }, [open, page]);

  // Shown while the bundle loads and for good if it fails: the RP login works without
  // the element, it just takes the full concierge page instead of the dialog.
  const fallback = (
    <Dialog open={open} onOpenChange={(next) => !next && dialog.hide()}>
      {/* The kit's own close button is named in English only. */}
      <DialogContent showCloseButton={false} className="sm:max-w-sm">
        <DialogTitle>{t("auth.wall.action", "Sign in")}</DialogTitle>
        <a href={login} onClick={forgetReturnPage} className={buttonVariants()}>
          {t("auth.continue", "Continue to sign in")}
        </a>
        <DialogClose type="button" className={buttonVariants({ variant: "outline" })}>
          {t("ui.close", "Close")}
        </DialogClose>
      </DialogContent>
    </Dialog>
  );

  // Ready only after the registry read in an effect, so `window` below is the browser's.
  if (element.status !== "ready") return fallback;
  return (
    <ConciergeSignIn
      scriptUrl={element.entry.scriptUrl}
      open={open}
      onOpenChange={(next) => !next && dialog.hide()}
      onSignedIn={() => {
        forgetReturnPage();
        window.location.assign(login);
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
