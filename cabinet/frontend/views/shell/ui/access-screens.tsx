"use client";

import { useT } from "@evinvest/i18n/react";
import { AuthWall, Button, Skeleton } from "@evinvest/uikit";
import type { ReactNode } from "react";

import type { Screen } from "@/views/shell/model/screen";
import { SessionControl } from "@/views/shell/ui/session-control";
import { MAIN_ID } from "@/views/shell/ui/shell";
import { useSignInDialog } from "@/features/auth";
import { ForbiddenScreen } from "@/shared/ui/forbidden-screen";
import { Logo } from "@/shared/ui/logo";
import { UnavailableScreen } from "@/shared/ui/unavailable-screen";

/** The state that stands in for the whole frame. `banner` still says why the reader is here. */
export function AccessScreen({ screen, banner }: { screen: Exclude<Screen, "page">; banner: ReactNode }) {
  if (screen === "sign-in") return <SignInScreen banner={banner} />;
  return (
    <div className="flex min-h-svh flex-col bg-background">
      {/* A refused account keeps its way out; an unknown one has no chip to show. */}
      {screen === "forbidden" && (
        <header className="flex justify-end p-3">
          <SessionControl />
        </header>
      )}
      <div className="flex flex-col gap-2 px-4 pt-4 empty:hidden md:px-8">{banner}</div>
      <main id={MAIN_ID} className="flex flex-1 flex-col justify-center">
        {screen === "forbidden" ? <ForbiddenScreen /> : <UnavailableScreen />}
      </main>
    </div>
  );
}

function SignInScreen({ banner }: { banner: ReactNode }) {
  const t = useT();
  const dialog = useSignInDialog();
  return (
    <div className="grid min-h-svh grid-cols-1 bg-background">
      <div className="col-start-1 row-start-1 opacity-40" aria-hidden inert>
        <ShellSkeleton />
      </div>
      <main id={MAIN_ID} className="col-start-1 row-start-1 flex min-w-0 flex-col items-center justify-center gap-3 p-4">
        <div className="flex w-full max-w-md flex-col gap-2 empty:hidden">{banner}</div>
        <div className="flex w-full max-w-md flex-col items-center rounded-panel border border-border bg-card pt-6 shadow-lg">
          <Logo className="h-12" />
          <AuthWall
            title={t("auth.wall.title", "Sign in to see this")}
            description={t("auth.wall.desc", "This part of the cabinet belongs to your account. Sign in or create one — it takes a minute.")}
          >
            <Button type="button" className="max-md:h-11" onClick={dialog.show}>
              {t("auth.wall.action", "Sign in")}
            </Button>
          </AuthWall>
        </div>
      </main>
    </div>
  );
}

function ShellSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <Skeleton className="h-14 w-full rounded-none" />
      <div className="flex flex-col gap-3 p-6">
        <Skeleton className="h-8 w-48" />
        <Skeleton className="h-32 w-full" />
        <Skeleton className="h-64 w-full" />
      </div>
    </div>
  );
}
