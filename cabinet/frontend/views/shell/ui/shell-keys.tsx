"use client";

import { useT } from "@evinvest/i18n/react";
import { type FindRow, type FindSection, type KeyBinding, useBinding, useKeymap, useSection } from "@evinvest/uikit";
import { LifeBuoy } from "lucide-react";
import { useRouter } from "next/navigation";

import type { ShellItem, ShellNavModel } from "@/views/shell/model/nav";
import { SUPPORT_EMAIL } from "@/shared/config/support";
import { useCabinetHref } from "@/shared/lib/cabinet-route";

const leafId = (item: ShellItem) => `go-${item.id}`;

/** The "go to" keys and what the palette searches. Renders nothing. */
export function ShellKeys({ nav }: { nav: ShellNavModel }) {
  const t = useT();
  const router = useRouter();
  const toHref = useCabinetHref();
  const go = (href: string) => router.push(toHref(href as `/${string}`));

  // The kit's KeymapProvider loops without end, and loses every key, if a binding changes
  // shape while its first registrations are still pending. The console rows arrive with the
  // session, which can be that early, so they wait until the palette's key is bound.
  const registered = useKeymap().bound.has("find");
  const reachable = registered ? [...nav.screens, ...nav.admin] : nav.screens;
  useBinding({
    on: { key: "g" },
    label: t("shell.goTo", "Go to"),
    children: reachable.map((item): KeyBinding => ({ on: { key: item.key }, id: leafId(item), run: { label: String(item.label), run: () => go(item.href) } })),
  });

  const open = t("shell.find.open", "Open");
  const screens: FindSection = { id: "screens", title: t("shell.find.screens", "Screens"), prefix: "go", verb: open };
  const products: FindSection = { id: "products", title: t("invest.products", "Products"), prefix: "product", verb: open };
  const admin: FindSection = { id: "admin", title: t("admin.eyebrow.administer", "Administer"), prefix: "admin", verb: open };
  const help: FindSection = { id: "help", title: t("shell.find.help", "Help"), prefix: "help", verb: open };

  const row = (item: ShellNavModel["products"][number]): FindRow => {
    const Icon = item.icon;
    return { id: item.id, title: String(item.label), subtitle: typeof item.description === "string" ? item.description : undefined, icon: <Icon className="size-4" />, run: () => go(item.href) };
  };
  useSection(screens, nav.screens.map((item) => ({ ...row(item), binding: leafId(item) })));
  useSection(products, nav.products.map(row));
  useSection(admin, nav.admin.map((item) => ({ ...row(item), binding: leafId(item) })));
  useSection(help, [{ id: "support", title: t("nav.support", "Support"), subtitle: SUPPORT_EMAIL, icon: <LifeBuoy className="size-4" />, run: () => window.location.assign(`mailto:${encodeURIComponent(SUPPORT_EMAIL)}`) }]);
  return null;
}
