"use client";

import { useT } from "@evinvest/i18n/react";
import { AppShell, BottomTabBar, FindProvider, KeymapProvider } from "@evinvest/uikit";
import type { ReactNode } from "react";

import { shellNav } from "@/views/shell/model/nav";
import { ShellKeys } from "@/views/shell/ui/shell-keys";
import { ShellTopBar } from "@/views/shell/ui/shell-top-bar";
import { NavIntent, WarmLink } from "@/views/shell/ui/warm-link";
import { allocationsResource } from "@/entities/fund/model/fund-resource";
import { useCabinetPathname } from "@/shared/lib/cabinet-route";
import { useResource } from "@/shared/lib/resource";
import { useSession } from "@/shared/lib/use-session";

export const MAIN_ID = "main-content";

// The panel's: a bare leader, since Alt chords get eaten by key remappers. Fields keep their typing.
const LEADER = { key: "z" };
const FIND_ON = { other: { key: "k", ctrl: true }, mac: { key: "k", meta: true } };

interface ShellProps {
  banner: ReactNode;
  onIntent: (href: string) => void;
  children: ReactNode;
}

/** The frame of every page the session may see: the top bar, and on a phone the tab bar too. */
export function Shell({ banner, onIntent, children }: ShellProps) {
  const t = useT();
  const pathname = useCabinetPathname();
  const session = useSession();
  // The open allocation registry, not a fixed list: a product appears because an operator
  // registered and opened it. A failed read leaves the products out rather than blocking
  // the navigation — it is not the place to surface an API error.
  const allocations = useResource(allocationsResource).data?.allocations ?? [];
  const nav = shellNav(t, session, allocations);

  return (
    <NavIntent value={onIntent}>
      <KeymapProvider leader={LEADER} labels={{ title: t("shell.keys", "Keyboard shortcuts") }}>
        <FindProvider
          on={FIND_ON}
          labels={{
            actions: t("shell.find.actions", "Actions"),
            again: t("shell.find.again", "Search again"),
            all: t("shell.find.all", "All"),
            close: t("shell.find.close", "Close"),
            empty: t("shell.find.empty", "Nothing matches"),
            jump: t("shell.find.jump", "Jump"),
            move: t("shell.find.move", "Move"),
            placeholder: t("shell.find.placeholder", "Search everything"),
            recent: t("shell.find.recent", "Recent"),
            run: t("shell.find.run", "Run"),
            title: t("nav.search", "Search"),
          }}
        >
          <ShellKeys nav={nav} />
          <a href={`#${MAIN_ID}`} className="sr-only z-50 rounded-control bg-card text-sm font-medium text-ink focus:not-sr-only focus:fixed focus:left-2 focus:top-2 focus:px-4 focus:py-3 focus:ring-2 focus:ring-ring">
            {t("nav.a11y.skip", "Skip to content")}
          </a>
          <AppShell
            breakpoint="md"
            // The kit hides its top bar below the breakpoint; a phone needs it for the account and the search.
            className="**:data-[slot=app-shell-top-bar]:block"
            mainProps={{ id: MAIN_ID, tabIndex: -1, className: "outline-none" }}
            topBar={<ShellTopBar nav={nav} pathname={pathname} />}
            banner={banner}
            tabBar={<BottomTabBar items={nav.sections} pathname={pathname} linkComponent={WarmLink} onItemIntent={(item) => onIntent(item.href)} labels={{ nav: t("nav.a11y.primary", "Primary") }} />}
          >
            {children}
          </AppShell>
        </FindProvider>
      </KeymapProvider>
    </NavIntent>
  );
}
