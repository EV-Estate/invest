"use client";

import { createContext, useContext, type ComponentProps } from "react";

import { Link } from "@/shared/ui/cabinet-link";

/** Told which screen the reader is about to open, so its reads can start early. */
export const NavIntent = createContext<(href: string) => void>(() => {});

/** The shell's link: pointer or keyboard intent warms the target. */
export function WarmLink({ onPointerEnter, onFocus, ...props }: ComponentProps<typeof Link>) {
  const warm = useContext(NavIntent);
  return (
    <Link
      {...props}
      onPointerEnter={(e) => {
        warm(props.href);
        onPointerEnter?.(e);
      }}
      onFocus={(e) => {
        warm(props.href);
        onFocus?.(e);
      }}
    />
  );
}
