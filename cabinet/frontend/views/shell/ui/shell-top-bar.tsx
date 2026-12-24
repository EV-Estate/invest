"use client";

import { useT } from "@evinvest/i18n/react";
import { Button, NavigationMenu, NavigationMenuList, NavMenu, NavMenuList, TopBar, FindField, resolveActiveNavItem, useKeymap } from "@evinvest/uikit";
import { LifeBuoy, Search } from "lucide-react";
import { useContext } from "react";

import type { ShellNavModel } from "@/views/shell/model/nav";
import { SessionControl } from "@/views/shell/ui/session-control";
import { NavIntent, WarmLink } from "@/views/shell/ui/warm-link";
import { SUPPORT_EMAIL } from "@/shared/config/support";
import { Link } from "@/shared/ui/cabinet-link";
import { Logo } from "@/shared/ui/logo";

/** Brand, sections, search, support and the account. Below `md` the sections are the tab bar's. */
export function ShellTopBar({ nav, pathname }: { nav: ShellNavModel; pathname: `/${string}` }) {
  const t = useT();
  const keymap = useKeymap();
  const warm = useContext(NavIntent);
  const activeId = resolveActiveNavItem(nav.sections, pathname)?.id;
  const menus: Partial<Record<string, { id: string; label: string; items: ShellNavModel["products"] }>> = {
    invest: nav.products.length > 0 ? { id: "products", label: t("invest.products", "Products"), items: nav.products } : undefined,
    admin: { id: "admin", label: t("admin.eyebrow.administer", "Administer"), items: nav.admin },
  };

  return (
    <TopBar
      className="gap-2 px-4 lg:px-8"
      start={
        <>
          <Link href="/" className="flex min-h-11 min-w-11 shrink-0 items-center justify-center rounded-control outline-none focus-visible:ring-2 focus-visible:ring-ring">
            <Logo className="h-7" />
          </Link>
          <NavigationMenu viewport={false} className="ml-2 hidden md:flex" aria-label={t("nav.a11y.primary", "Primary")}>
            <NavigationMenuList>
              {nav.sections.map((section) => {
                const menu = menus[section.id];
                return (
                  // `href` is zone-relative: `WarmLink` adds the locale.
                  <NavMenu key={section.id} label={section.label} href={section.href} current={section.id === activeId} linkComponent={WarmLink} className="px-2.5 lg:px-4">
                    {menu && <NavMenuList groups={[menu]} pathname={pathname} linkComponent={WarmLink} onItemIntent={(item) => warm(item.href)} />}
                  </NavMenu>
                );
              })}
            </NavigationMenuList>
          </NavigationMenu>
        </>
      }
      end={
        <div className="flex items-center gap-1">
          <FindField className="mr-1 hidden w-56 xl:flex" />
          <Button type="button" variant="ghost" size="sm" icon className="max-md:size-11 xl:hidden" aria-label={t("nav.search", "Search")} onClick={() => keymap.run("find")}>
            <Search aria-hidden />
          </Button>
          <Button asChild variant="ghost" size="sm" icon className="max-md:size-11">
            <a href={`mailto:${encodeURIComponent(SUPPORT_EMAIL)}`} aria-label={t("nav.support", "Support")}>
              <LifeBuoy aria-hidden />
            </a>
          </Button>
          <SessionControl />
        </div>
      }
    />
  );
}
