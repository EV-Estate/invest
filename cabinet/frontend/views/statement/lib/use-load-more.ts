"use client";

import { useState } from "react";

import { RequestError } from "@/shared/lib/api-client";
import type { Read } from "@/shared/lib/resource";
import { type CursorPage, loadedPages, type Older, withPage } from "@/views/statement/lib/pages";

export function useLoadMore<P extends CursorPage>(read: Read<P>, fetchPage: (cursor: string) => Promise<P>) {
  const [older, setOlder] = useState<Older<P> | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const first = read.data;
  const pages = first === undefined ? [] : loadedPages(first, older);
  const cursor = pages.at(-1)?.next_cursor ?? null;

  const loadMore = async () => {
    if (first === undefined || cursor === null || loading) return;
    setLoading(true);
    setError(null);
    try {
      const page = await fetchPage(cursor);
      setOlder((current) => withPage(first, current, page));
    } catch (e) {
      // The BFF no longer knows the cursor: the list is begun again.
      if (e instanceof RequestError && e.apiCode === "invalid_cursor") {
        setOlder(null);
        await read.refresh();
      } else {
        setError(e);
      }
    } finally {
      setLoading(false);
    }
  };

  return { pages, hasMore: cursor !== null, loading, error, loadMore };
}
