"use client";

import { rpLoginHref } from "@evinvest/concierge";
import { useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";

import { AUTH_ERROR_PARAM, forgetReturnPage, takeReturnPage } from "@/features/auth/model/return-page";
import { BASE_PATH, apiPath } from "@/shared/config/base-path";
import { useCabinetPathname } from "@/shared/lib/cabinet-route";
import { SIGN_IN_PARAM } from "@/shared/lib/session-gate";
import { useSession } from "@/shared/lib/use-session";

/**
 * Finishes a Google or GitHub sign-in. The round trip ends on the cabinet's root with an
 * evinvest.ltd session but no invest one, so a guest who lands there with a remembered page
 * goes on through the BFF's login, which is silent by then and returns to that page.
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
    const failure = params.get(AUTH_ERROR_PARAM);
    if (status === "guest" && failure !== null) {
      // The sign-in element reads the failure off the URL it opens on.
      const back = new URL(page ?? window.location.pathname, window.location.origin);
      back.searchParams.set(AUTH_ERROR_PARAM, failure);
      back.searchParams.set(SIGN_IN_PARAM, "");
      router.replace(`${back.pathname.slice(BASE_PATH.length) || "/"}${back.search}`);
    } else if (page !== null && status === "guest") {
      window.location.replace(rpLoginHref(page, apiPath("/api/auth/login")));
    } else if (page !== null) {
      router.replace(page.slice(BASE_PATH.length) || "/");
    }
  }, [status, pathname, params, router]);

  return null;
}
