import type { Cursor, Page } from '@server/types';

/** The server's `MAX_PAGE_LIMIT` (`server/src/http/page.schema.ts`): `@server` is types-only. */
export const MAX_PAGE_LIMIT = 1000;

/** Every item of a list, following `nextCursor` from the first page. */
export async function fetchAllPages<T>(fetchPage: (cursor?: Cursor) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let cursor: Cursor | undefined;
  do {
    const page = await fetchPage(cursor);
    items.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor !== undefined);
  return items;
}
