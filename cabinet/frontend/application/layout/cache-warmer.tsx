"use client";

// Warms the reads shared by most screens once there is a session to read them with. Renders
// nothing. Whose the cached values are, and when they go, is the SessionProvider's.

import { useEffect } from "react";

import { warmShell } from "@/application/prefetch";
import { useSession } from "@/shared/lib/use-session";

export function CacheWarmer() {
  const active = useSession().status === "active";
  useEffect(() => (active ? warmShell() : undefined), [active]);
  return null;
}
