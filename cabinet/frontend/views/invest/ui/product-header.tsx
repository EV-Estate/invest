"use client";

// The header of `/invest/[service]`: the product's mark, name, state and the way to the book.

import { StaggerItem } from "@/shared/ui/motion";
import type { BookPolicy } from "@/shared/contracts/book";
import type { FundNav } from "@/shared/contracts";
import type { ResourceSeed } from "@/shared/lib/resource";
import { cn } from "@/shared/lib/cn";
import { ProductIcon, productTone } from "@/shared/ui/icons/products";
import { PAGE_TITLE } from "@/shared/ui/page-frame";
import { isClosed, isInKind, isLocked, type Product } from "@/views/invest/lib/product";
import { ProductBadges } from "@/views/invest/ui/atoms";
import { InKindBadge } from "@/views/invest/ui/backing-badge";
import { TradeLink } from "@/views/invest/ui/trade-link";

export function ProductHeader({ product, nav, bookSeed }: { product: Product; nav: FundNav | null; bookSeed?: ResourceSeed<BookPolicy> }) {
  return (
    <StaggerItem as="header" className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-3">
          {/* The same mark and tint the products menu and the invest card drew, so arriving here
              from either one lands on a header that is recognisably the row just clicked. */}
          <span className={cn("flex size-10 shrink-0 items-center justify-center rounded-xl", productTone(product.service))}>
            <ProductIcon icon={product.icon} className="size-5" />
          </span>
          <h1 className={cn(PAGE_TITLE, "wrap-anywhere")}>{product.title}</h1>
          <ProductBadges closed={isClosed(product)} locked={isLocked(product)} stale={nav?.stale ?? false} />
          {isInKind(product) && <InKindBadge />}
        </div>
        {product.summary && <p className="max-w-xl pt-1 text-sm text-ink-soft">{product.summary}</p>}
      </div>
      {/* The secondary market, beside the primary one: trading units with other holders
          is a different act from subscribing, priced by the book rather than the NAV. */}
      <TradeLink service={product.service} seed={bookSeed} />
    </StaggerItem>
  );
}
