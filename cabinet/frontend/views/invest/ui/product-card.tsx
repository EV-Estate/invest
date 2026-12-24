"use client";

// One product on `/invest`, as a card that explains itself: what it is (`summary`), what
// backs it, what it charges, how money comes back out, what it is worth and since when,
// and how full it is — then the one action this caller can actually take (#384).
//
// It carries its own NAV, fee and
// book reads: the catalog RPC is presentation-only, and all three are cached per fund and
// shared with the product page, so opening a product from here opens on what the card
// already showed.

import { useLocale, useT } from "@evinvest/i18n/react";
import { Badge, Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle, KeyValue } from "@evinvest/uikit";

import { bookPolicyResource } from "@/entities/book/model/book-resource";
import { ownedUnits } from "@/entities/fund/lib/holdings";
import { feePolicyResource, fundNavResource } from "@/entities/fund/model/fund-resource";
import { cn } from "@/shared/lib/cn";
import { VALENCE_CLASS } from "@/shared/lib/money";
import { type ResourceSeed, useSeededResource } from "@/shared/lib/resource";
import type { FeePolicy, FundNav } from "@/shared/contracts";
import type { BookPolicy } from "@/shared/contracts/book";
import { ProductIcon, productTone } from "@/shared/ui/icons/products";
import { ReadFigure } from "@/shared/ui/read-state";
import { cardCta } from "@/views/invest/lib/catalog-card";
import { formatSignedUsdt, formatUnits, formatUsdt, valence } from "@/views/invest/lib/format";
import { heldPosition, isClosed, isInKind, isLocked, type Product } from "@/views/invest/lib/product";
import { SupplyBar } from "@/views/invest/ui/atoms";
import { BackingBadge } from "@/views/invest/ui/backing-badge";
import { ProductCta } from "@/views/invest/ui/product-cta";
import { MarkDate, ProductFacts, type ProductTerms } from "@/views/invest/ui/product-facts";

/** This card's three reads as the server made them; any one may be missing. */
export interface ProductCardSeed {
  nav?: ResourceSeed<FundNav>;
  fee?: ResourceSeed<FeePolicy>;
  book?: ResourceSeed<BookPolicy>;
}

export function ProductCard({ product, seed }: { product: Product; seed?: ProductCardSeed }) {
  const navRead = useSeededResource(fundNavResource, seed?.nav, product.service);
  const feeRead = useSeededResource(feePolicyResource, seed?.fee, product.service);
  const bookRead = useSeededResource(bookPolicyResource, seed?.book, product.service);
  return <ProductCardBody product={product} nav={navRead} fee={feeRead} book={bookRead} />;
}

export function ProductCardBody({ product, nav: navRead, fee, book }: ProductTerms) {
  const t = useT();
  const locale = useLocale();

  const nav = navRead.data;
  const held = heldPosition(product);
  const closed = isClosed(product);
  const locked = isLocked(product);
  // One badge slot, so a stale mark takes the place of "Open" rather than joining it: the
  // page's `ProductBadges` has room for both, the card's title row does not.
  const stale = nav?.stale ?? false;
  const cta = cardCta({ product, nav, bookOpen: book.data?.book_open });

  return (
    <Card className="gap-4 py-4">
      <CardHeader className="px-4">
        <CardTitle role="heading" aria-level={2} className="flex min-w-0 items-center gap-3">
          {/* Tinted by service id, not fixed to t1: the card and the products menu's row are the
              same fund seen twice, and a single accent for every card made a catalog of
              them read as one block. */}
          <span className={cn("flex size-9 shrink-0 items-center justify-center rounded-lg", productTone(product.service))}>
            <ProductIcon icon={product.icon} className="size-4.5" />
          </span>
          <span className="min-w-0 wrap-anywhere">{product.title}</span>
        </CardTitle>
        {/* The strategy in a line. A product registered without a summary holds no blank line open. */}
        {product.summary && <CardDescription className="line-clamp-2">{product.summary}</CardDescription>}
        {/* i18n-max: 12 — the badge takes its width out of the fund's name. */}
        <CardAction>
          <Badge tone={closed || stale ? "warn" : locked ? "neutral" : "positive"} className={cn(!closed && !stale && locked && "text-ink-soft")}>
            {closed ? t("invest.badge.redeemOnly", "Redeem only") : locked ? t("invest.badge.locked", "Locked") : stale ? t("invest.badge.staleNav", "Stale NAV") : t("invest.badge.open", "Open")}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex flex-1 flex-col gap-3 px-4">
        <BackingBadge inKind={isInKind(product)} />
        <div className="flex flex-col gap-2 tabular-nums wrap-anywhere">
          <KeyValue label={t("invest.navPerUnit", "NAV / unit")} value={<ReadFigure read={navRead}>{(mark) => `${formatUsdt(mark.nav, locale)} USDT`}</ReadFigure>} />
          <p className="text-xs text-ink-soft">{nav ? <MarkDate nav={nav} /> : navRead.error !== null && t("err.fundRefresh", "Couldn't refresh this fund")}</p>
          {held ? (
            <>
              <KeyValue label={t("invest.yourUnits", "Your units")} value={formatUnits(ownedUnits(held), locale)} />
              <KeyValue label={t("invest.value", "Value")} value={`${formatUsdt(held.value, locale)} USDT`} />
              <KeyValue label={t("invest.pnl", "P&L")} value={<span className={VALENCE_CLASS[valence(held.pnl)]}>{formatSignedUsdt(held.pnl, locale)} USDT</span>} />
            </>
          ) : (
            <KeyValue label={t("invest.yourPosition", "Your position")} value={t("invest.notInvestedYet", "Not invested yet")} />
          )}
        </div>

        <ProductFacts product={product} fee={fee} nav={navRead} book={book} className="space-y-1.5 text-xs" />

        {nav && <SupplyBar issued={nav.units_outstanding} cap={nav.unit_cap} />}

        <ProductCta cta={cta} service={product.service} title={product.title} />
      </CardContent>
    </Card>
  );
}
