"use client";

// The middle column: the book, or the tape, one at a time. Both read the cache the
// socket writes into; the pane itself holds only which of the two is showing.

import { useState } from "react";

import { useT } from "@evinvest/i18n/react";
import { Tabs, TabsTrigger } from "@evinvest/uikit";

import type { Price } from "@/shared/lib/money";
import { CabinetTabsList } from "@/shared/ui/tabs-list";
import { BookLevels } from "@/views/trade/ui/book-levels";
import { TerminalPane, TerminalPaneBody, TerminalPaneHeader } from "@/views/trade/ui/terminal";
import { TradesTape } from "@/views/trade/ui/trades-tape";

type BookTab = "book" | "trades";

export function BookPane({ service, onPick }: { service: string; onPick: (price: Price) => void }) {
  const t = useT();
  const [tab, setTab] = useState<BookTab>("book");
  return (
    <TerminalPane area="book">
      <TerminalPaneHeader>
        <Tabs value={tab} onValueChange={(v) => setTab(v === "trades" ? "trades" : "book")}>
          <CabinetTabsList className="h-7">
            <TabsTrigger value="book" className="text-xs">
              {t("trade.book.title", "Book")}
            </TabsTrigger>
            <TabsTrigger value="trades" className="text-xs">
              {t("trade.book.tape", "Trades")}
            </TabsTrigger>
          </CabinetTabsList>
        </Tabs>
      </TerminalPaneHeader>
      <TerminalPaneBody>{tab === "book" ? <BookLevels service={service} onPick={onPick} /> : <TradesTape service={service} />}</TerminalPaneBody>
    </TerminalPane>
  );
}
