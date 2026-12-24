"use client";

// One paged list of the statement: a table from `lg`, rows below it, and "Load more".

import { useLocale, useT } from "@evinvest/i18n/react";
import { Button, Empty, EmptyDescription, EmptyHeader, EmptyTitle, ListRow, ListRows, Skeleton, Spinner, Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from "@evinvest/uikit";

import { useEffect, useRef } from "react";

import type { OperationStatus } from "@/entities/fund/lib/operation-status";
import { OperationStatusBadge } from "@/entities/fund/ui/operation-status-badge";
import { formatDay } from "@/shared/lib/datetime";
import type { Read } from "@/shared/lib/resource";
import { ReadState } from "@/shared/ui/read-state";
import { ResourceError } from "@/shared/ui/resource-error";
import type { CursorPage } from "@/views/statement/lib/pages";
import { useLoadMore } from "@/views/statement/lib/use-load-more";

export interface Entry {
  id: string;
  /** Unix seconds; a redemption carries none. */
  at?: string;
  fund: string;
  units: string;
  cash: string;
  status: OperationStatus;
  /** Why it failed, or what is left of a fee. */
  note: string | null;
}

interface StatementListProps<P extends CursorPage> {
  read: Read<P>;
  fetchPage: (cursor: string) => Promise<P>;
  entriesOf: (page: P) => Entry[];
  dated: boolean;
  empty: { title: string; description: string };
}

export function StatementList<P extends CursorPage>({ read, fetchPage, entriesOf, dated, empty }: StatementListProps<P>) {
  const t = useT();
  const { pages, hasMore, loading, error, loadMore } = useLoadMore(read, fetchPage);
  const entries = pages.flatMap(entriesOf);
  const list = useRef<HTMLDivElement>(null);
  /** Where the rows asked for will begin, until they are there to take the focus. */
  const arriving = useRef<number | null>(null);
  const more = () => {
    arriving.current = entries.length;
    void loadMore();
  };
  useEffect(() => {
    if (arriving.current === null || entries.length <= arriving.current) return;
    // The table and the rows both hold the entry; one of them is not displayed.
    const rows = [...(list.current?.querySelectorAll<HTMLElement>(`[data-entry="${arriving.current}"]`) ?? [])];
    rows.find((row) => row.offsetParent !== null)?.focus();
    arriving.current = null;
  }, [entries.length]);
  return (
    <ReadState
      read={read}
      skeleton={<Skeleton className="h-96 w-full" />}
      empty={{
        when: (page) => entriesOf(page).length === 0 && page.next_cursor === null,
        show: (
          <Empty className="border">
            <EmptyHeader>
              <EmptyTitle>{empty.title}</EmptyTitle>
              <EmptyDescription>{empty.description}</EmptyDescription>
            </EmptyHeader>
          </Empty>
        ),
      }}
    >
      {() => (
        <div ref={list} className="flex flex-col gap-3">
          <EntryTable entries={entries} dated={dated} />
          <EntryRows entries={entries} />
          {error !== null && <ResourceError error={error} onRetry={more} retrying={loading} />}
          {/* Not `disabled` while loading: that would drop the focus. */}
          {hasMore && (
            <Button type="button" variant="outline" className="self-center aria-disabled:opacity-50 max-md:h-11" aria-disabled={loading} onClick={more}>
              {loading && <Spinner aria-hidden />}
              {t("statement.loadMore", "Load more")}
            </Button>
          )}
        </div>
      )}
    </ReadState>
  );
}

function EntryTable({ entries, dated }: { entries: Entry[]; dated: boolean }) {
  const t = useT();
  const locale = useLocale();
  return (
    <TableCard className="hidden overflow-x-auto lg:block">
      <Table density="compact">
        <TableHeader>
          <TableRow>
            {dated && <TableHead>{t("statement.date", "Date")}</TableHead>}
            <TableHead>{t("dash.fund", "Fund")}</TableHead>
            <TableHead align="end">{t("invest.receipt.units", "Units")}</TableHead>
            <TableHead align="end">{t("invest.receipt.cash", "Cash")}</TableHead>
            <TableHead>{t("statement.status", "Status")}</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {entries.map((e, i) => (
            <TableRow key={e.id} data-entry={i} tabIndex={-1} className="outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset">
              {dated && <TableCell className="whitespace-nowrap">{formatDay(e.at, locale)}</TableCell>}
              <TableCell>{e.fund}</TableCell>
              <TableCell align="end" className="tabular-nums">
                {e.units}
              </TableCell>
              <TableCell align="end" className="tabular-nums">
                {e.cash}
              </TableCell>
              <TableCell>
                <OperationStatusBadge status={e.status} />
                {e.note !== null && <p className="pt-1 text-xs text-ink-soft">{e.note}</p>}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </TableCard>
  );
}

function EntryRows({ entries }: { entries: Entry[] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <ListRows variant="card" className="lg:hidden">
      {entries.map((e, i) => (
        <ListRow key={e.id}>
          <div data-entry={i} tabIndex={-1} className="flex min-w-0 flex-1 flex-col gap-1 rounded-sm outline-none wrap-anywhere focus-visible:ring-2 focus-visible:ring-ring">
            <span className="flex items-start justify-between gap-3">
              <span className="min-w-0 font-medium">{e.fund}</span>
              <OperationStatusBadge status={e.status} />
            </span>
            <span className="tabular-nums">{e.cash}</span>
            <span className="text-xs tabular-nums text-ink-soft">
              {e.at !== undefined && `${formatDay(e.at, locale)} · `}
              {t("statement.unitsLine", "Units: {units}", { units: e.units })}
            </span>
            {e.note !== null && <span className="text-xs text-ink-soft">{e.note}</span>}
          </div>
        </ListRow>
      ))}
    </ListRows>
  );
}
