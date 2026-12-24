// Reading a paged list to its end, for a screen that needs the whole of it: "nothing is
// awaiting settlement" is only true of a list that was read to the last page.

import { RequestError } from "@/shared/lib/api-client";

interface Page {
  next_cursor: string | null;
}

/** The BFF's largest page. */
const PAGE_LIMIT = 200;

const query = (cursor: string | null): string => (cursor === null ? `limit=${PAGE_LIMIT}` : `limit=${PAGE_LIMIT}&cursor=${encodeURIComponent(cursor)}`);

/** Every page in order. One that fails fails the whole read: a part of a list is not the list. */
export async function allPages<P extends Page>(read: (query: string) => Promise<P>): Promise<P[]> {
  const pages: P[] = [];
  let cursor: string | null = null;
  do {
    const page: P = await read(query(cursor));
    pages.push(page);
    cursor = page.next_cursor;
  } while (cursor !== null);
  return pages;
}

/** `allPages`, begun again once when the BFF no longer knows the cursor. */
export async function wholeList<P extends Page>(read: (query: string) => Promise<P>): Promise<P[]> {
  try {
    return await allPages(read);
  } catch (error) {
    if (error instanceof RequestError && error.apiCode === "invalid_cursor") return allPages(read);
    throw error;
  }
}
