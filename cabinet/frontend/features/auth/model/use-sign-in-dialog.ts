"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { AUTH_ERROR_PARAM } from "@/features/auth/model/return-page";
import { SIGN_IN_PARAM } from "@/shared/lib/session-gate";

/**
 * The sign-in dialog's state lives in the URL: `?login` opens it over whatever page
 * carries it, so a link from anywhere (the landing, an email, `/login`) opens the same
 * one, and closing it leaves the page as it was.
 */
export function useSignInDialog() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();

  function replaceWithout(...names: string[]): void {
    const rest = new URLSearchParams(params);
    for (const name of names) rest.delete(name);
    const search = rest.toString();
    router.replace(search ? `${pathname}?${search}` : pathname, { scroll: false });
  }

  return {
    open: params.has(SIGN_IN_PARAM),
    show() {
      const query = new URLSearchParams(params);
      // A new attempt: concierge's element would report the last failure as its own.
      query.delete(AUTH_ERROR_PARAM);
      query.set(SIGN_IN_PARAM, "");
      router.replace(`${pathname}?${query.toString()}`, { scroll: false });
    },
    hide() {
      replaceWithout(SIGN_IN_PARAM, AUTH_ERROR_PARAM);
    },
    /** Withdraw the request to sign in, and leave a failure's notice to its reader. */
    withdraw() {
      replaceWithout(SIGN_IN_PARAM);
    },
  };
}
