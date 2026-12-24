"use client";

import { usePathname, useSearchParams } from "next/navigation";

import { switchAccountHref } from "@/features/auth/model/login-href";
import { returnPageOf } from "@/features/auth/model/return-page";

/** Where "Switch account" goes; the new account comes back to this page. */
export function useSwitchAccountHref(): string {
  return switchAccountHref(returnPageOf(usePathname(), useSearchParams()));
}
