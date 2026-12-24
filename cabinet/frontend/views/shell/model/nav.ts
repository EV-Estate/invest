// What the shell's navigation holds for one session: the one list behind the top bar, the
// phone's tab bar, the search palette and the "go to" keys.

import type { Translate } from "@evinvest/i18n";
import type { NavItem } from "@evinvest/uikit";
import { Boxes, Home, Layers, LineChart, Percent, PiggyBank, Receipt, Shield, UserRound, Wallet } from "lucide-react";

import type { Allocation } from "@/shared/contracts";
import { meets, requirementOf } from "@/shared/config/route-permissions";
import { sessionUser, type SessionState } from "@/shared/lib/session-state";
import { productGlyph } from "@/shared/ui/icons/products";

export interface ShellItem extends NavItem {
  href: `/${string}`;
  /** The key after `leader g`. */
  key: string;
}

export interface ShellNavModel {
  /** The top bar's and the tab bar's entries; `admin` is one of them for an admin seat. */
  sections: NavItem[];
  /** The investor's screens, each of them a page of its own. */
  screens: ShellItem[];
  products: NavItem[];
  /** The console rows this seat can open. */
  admin: ShellItem[];
}

const item = (id: string, href: `/${string}`, key: string, label: string, icon: NavItem["icon"], description?: string): ShellItem => ({ id, href, key, label, icon, description });

// The allocation console (D11). Each row is shown to the seats its screen admits
// (`shared/config/route-permissions.ts`): an `invest:valuation:post` seat alone sees only
// Valuation, since every other console route needs `invest:allocation:manage`.
const adminRows = (t: Translate): ShellItem[] => [
  item("admin-allocations", "/admin/allocations", "l", t("nav.allocations", "Allocations"), Boxes),
  item("admin-valuation", "/admin/valuation", "v", t("nav.valuation", "Valuation & redemptions"), Receipt),
  item("admin-fees", "/admin/fees", "f", t("nav.fees", "Fees"), Percent),
  item("admin-revenue", "/admin/revenue", "r", t("nav.revenue", "Revenue stats"), PiggyBank),
  item("admin-treasury", "/admin/treasury", "t", t("nav.heldThrough", "Held through allocations"), Layers),
];

export function shellNav(t: Translate, session: SessionState, allocations: readonly Pick<Allocation, "service" | "title" | "icon">[]): ShellNavModel {
  const portfolio = item("portfolio", "/", "p", t("nav.portfolio", "Portfolio"), Home, t("nav.desc.portfolio", "What you own and what it is worth"));
  const invest = item("invest", "/invest", "i", t("nav.invest", "Invest"), LineChart, t("nav.desc.invest", "Products you can invest in"));
  const wallet = item("wallet", "/wallet", "w", t("nav.wallet", "Wallet"), Wallet, t("nav.desc.wallet", "Your cash"));
  const account = item("account", "/account", "a", t("nav.account", "Account"), UserRound, t("nav.desc.account", "Profile, security and verification"));

  const admin = sessionUser(session)?.isAdmin ? adminRows(t).filter((row) => meets(requirementOf(row.href), session)) : [];
  // The console collapses to one entry standing in for its rows.
  const consoleEntry: NavItem[] = admin[0] ? [{ id: "admin", href: admin[0].href, label: t("nav.admin", "Admin"), icon: Shield, description: undefined, also: ["/admin"] }] : [];

  return {
    sections: [portfolio, invest, wallet, ...consoleEntry, account],
    screens: [portfolio, invest, wallet, account],
    products: allocations.map((p) => ({ id: `product-${p.service}`, href: `/invest/${encodeURIComponent(p.service)}`, label: p.title, icon: productGlyph(p.icon), description: undefined })),
    admin,
  };
}
