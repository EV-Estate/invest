"use client";

import { Fragment, type ReactNode } from "react";

import { SessionChangedNotice } from "@/application/layout/session-changed-notice";
import { prefetchRoute } from "@/application/prefetch";
import { AuthErrorNotice } from "@/features/auth";
import { SignOutNotice } from "@/features/sign-out";
import { requirementOf } from "@/shared/config/route-permissions";
import { useCabinetPathname } from "@/shared/lib/cabinet-route";
import { useSession, useVisit } from "@/shared/lib/use-session";
import { AccessScreen, screenFor, Shell } from "@/views/shell";

/**
 * The route gate and the frame: a page the session may see sits in the shell; otherwise a
 * full-screen state says what is missing (`views/shell/model/screen.ts`).
 *
 * The page is mounted anew for each visitor: one that needs no session (the account page)
 * stays on screen through a sign-out, and would keep the last user's data for the next.
 */
export function AppFrame({ maybeSignedIn, children }: { maybeSignedIn: boolean; children: ReactNode }) {
  const session = useSession();
  const visit = useVisit();
  const pathname = useCabinetPathname();
  const screen = screenFor(requirementOf(pathname), session, maybeSignedIn);
  const banner = (
    <>
      <SessionChangedNotice />
      <AuthErrorNotice />
      <SignOutNotice />
    </>
  );

  if (screen !== "page") return <AccessScreen screen={screen} banner={banner} />;
  return (
    <Shell banner={banner} onIntent={prefetchRoute}>
      <Fragment key={visit}>{children}</Fragment>
    </Shell>
  );
}
