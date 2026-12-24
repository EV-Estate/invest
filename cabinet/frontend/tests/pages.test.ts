import { describe, expect, it } from "vitest";

import { RequestError } from "@/shared/lib/api-client";
import { allPages, wholeList } from "@/shared/lib/pages";

interface Page {
  rows: number[];
  next_cursor: string | null;
}

const unknownCursor = () => new RequestError("x", 400, null, {}, "invalid_cursor");

/** Answers in order, and notes what was asked. */
function reader(...answers: (Page | Error)[]) {
  const asked: string[] = [];
  const read = async (query: string): Promise<Page> => {
    asked.push(query);
    const answer = answers.shift();
    if (answer === undefined) throw new Error("no page scripted");
    if (answer instanceof Error) throw answer;
    return answer;
  };
  return { asked, read };
}

const first: Page = { rows: [1, 2], next_cursor: "a/b+c=" };
const last: Page = { rows: [3], next_cursor: null };

describe("a paged list", () => {
  it("should be read to its last page, in order, with the cursor escaped", async () => {
    const { asked, read } = reader(first, last);
    await expect(allPages(read)).resolves.toEqual([first, last]);
    expect(asked).toEqual(["limit=200", "limit=200&cursor=a%2Fb%2Bc%3D"]);
  });

  it("should take one request when there is one page", async () => {
    const { asked, read } = reader(last);
    await expect(allPages(read)).resolves.toEqual([last]);
    expect(asked).toHaveLength(1);
  });

  it("should fail, and not read for ever, when there is always one more page", async () => {
    let reads = 0;
    const read = async (): Promise<Page> => {
      reads += 1;
      if (reads > 1000) throw new Error("no bound");
      return { rows: [], next_cursor: String(reads) };
    };
    await expect(allPages(read)).rejects.toThrow("more than 50 pages");
    expect(reads).toBe(50);
  });

  it("should fail as a whole when a later page fails", async () => {
    const { read } = reader(first, new Error("lost"));
    await expect(wholeList(read)).rejects.toThrow("lost");
  });

  it("should begin again from the first page when the cursor is no longer known", async () => {
    const { asked, read } = reader(first, unknownCursor(), first, last);
    await expect(wholeList(read)).resolves.toEqual([first, last]);
    expect(asked).toEqual(["limit=200", "limit=200&cursor=a%2Fb%2Bc%3D", "limit=200", "limit=200&cursor=a%2Fb%2Bc%3D"]);
  });

  it("should begin again only once", async () => {
    const { asked, read } = reader(first, unknownCursor(), first, unknownCursor());
    await expect(wholeList(read)).rejects.toMatchObject({ apiCode: "invalid_cursor" });
    expect(asked).toHaveLength(4);
  });
});
