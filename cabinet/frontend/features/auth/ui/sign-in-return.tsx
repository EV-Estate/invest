"use client";

import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { loginHref } from "@/features/auth/model/login-href";
import { AUTH_ERROR_PARAM, forgetReturnPage, takeReturnPage } from "@/features/auth/model/return-page";
import { BASE_PATH } from "@/shared/config/base-path";
import { useCabinetPathname } from "@/shared/lib/cabinet-route";
import { SIGN_IN_PARAM } from "@/shared/lib/session-gate";
import { useSession } from "@/shared/lib/use-session";

/**
 * Finishes a Google or GitHub sign-in. The round trip ends on the cabinet's root with an
 * evinvest.ltd session but no invest one, so a guest who lands there with a remembered page
 * goes on through the BFF's login, which is silent by then and returns to that page. A round
 * trip that failed goes back to it with the reason, for `AuthErrorNotice`.
 *
 * Decided once per page load, when the session is first known. Renders nothing.
 */
export function SignInReturn() {
  const router = useRouter();
  const pathname = useCabinetPathname();
  const params = useSearchParams();
  const { status } = useSession();
  const decided = useRef(false);

  useEffect(() => {
    if (decided.current || status === "loading" || status === "unavailable") return;
    decided.current = true;
    if (pathname !== "/" || params.has(SIGN_IN_PARAM)) {
      // Signed in some other way: left behind, the page would start a login after a sign-out.
      if (status !== "guest") forgetReturnPage();
      return;
    }

    const page = takeReturnPage();
    if (page === null) return;
    const failure = params.get(AUTH_ERROR_PARAM);
    if (failure === null && status === "guest") {
      window.location.replace(loginHref(page));
      return;
    }
    const back = new URL(page, window.location.origin);
    if (failure !== null) back.searchParams.set(AUTH_ERROR_PARAM, failure);
    router.replace(`${back.pathname.slice(BASE_PATH.length) || "/"}${back.search}`);
  }, [status, pathname, params, router]);

  return null;
}
