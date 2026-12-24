"use client";

import { useT } from "@evinvest/i18n/react";

import { Fragment, type ReactNode } from "react";

import { AuthWall, Button } from "@evinvest/uikit";

import { useSignInDialog } from "@/features/auth";
import { meets, requirementOf } from "@/shared/config/route-permissions";
import { useCabinetPathname } from "@/shared/lib/cabinet-route";
import { useSession, useVisit } from "@/shared/lib/use-session";
import { ForbiddenScreen } from "@/shared/ui/forbidden-screen";
import { UnavailableScreen } from "@/shared/ui/unavailable-screen";

/**
 * What the page shows this caller: itself when the session meets what the section needs
 * (`shared/config/route-permissions.ts`), a sign-in wall for a guest, a 403 for an account
 * that lacks it, a retry while nobody can say who they are. Cosmetic in the sense the
 * BFF is the boundary — but it is what keeps a guest's page from firing a request that could
 * only answer 401.
 *
 * `maybeSignedIn` is whether a session cookie came with the page. No cookie is a guest for
 * certain; a cookie may outlive its session, so it only picks what the page shows until the
 * BFF has answered. Requests wait for that answer, and a guest's are never sent.
 *
 * The page is mounted anew for each visitor: one that needs no session (the account page)
 * stays on screen through a sign-out, and would keep the last user's data for the next.
 */
export function RouteGate({ maybeSignedIn, children }: { maybeSignedIn: boolean; children: ReactNode }) {
  const t = useT();
  const session = useSession();
  const visit = useVisit();
  const pathname = useCabinetPathname();
  const dialog = useSignInDialog();

  const requirement = requirementOf(pathname);
  const unknown = session.status === "loading" || session.status === "unavailable";

  if (meets(requirement, session) || (session.status === "loading" && maybeSignedIn)) return <Fragment key={visit}>{children}</Fragment>;
  if (session.status === "guest" || (unknown && !maybeSignedIn)) {
    return (
      <AuthWall
        className="m-4 min-h-[60dvh] sm:m-8"
        title={t("auth.wall.title", "Sign in to see this")}
        description={t("auth.wall.desc", "This part of the cabinet belongs to your account. Sign in or create one — it takes a minute.")}
      >
        <Button type="button" onClick={dialog.show}>
          {t("auth.wall.action", "Sign in")}
        </Button>
      </AuthWall>
    );
  }
  return unknown ? <UnavailableScreen /> : <ForbiddenScreen />;
}
