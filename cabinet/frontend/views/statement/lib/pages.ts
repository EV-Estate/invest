// The older pages of a list, tied to the first page they were reached from: when that page is
// read again (a mutation, another account), they no longer continue it and are dropped.

export interface CursorPage {
  next_cursor: string | null;
}

export interface Older<P extends CursorPage> {
  first: P;
  pages: P[];
}

/** The first page and whatever still continues it. */
export function loadedPages<P extends CursorPage>(first: P, older: Older<P> | null): P[] {
  return older?.first === first ? [first, ...older.pages] : [first];
}

export function withPage<P extends CursorPage>(first: P, older: Older<P> | null, page: P): Older<P> {
  return { first, pages: [...loadedPages(first, older).slice(1), page] };
}
