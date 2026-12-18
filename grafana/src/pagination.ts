import type { Cursor, Page } from '@server/types';

/** The server's `MAX_PAGE_LIMIT` (`server/src/http/page.schema.ts`): `@server` is types-only. */
const MAX_PAGE_LIMIT = 1000;

/** Tables carry all their columns, and the Go proxy caps a resource response at 1 MiB. */
export const TABLE_PAGE_LIMIT = 100;

export type PageParams = { limit: number; cursor?: Cursor };

/** Every item of a list, following `nextCursor` from the first page, which gets no `cursor` key. */
export async function fetchAllPages<T>(
  fetchPage: (params: PageParams) => Promise<Page<T>>,
  limit = MAX_PAGE_LIMIT
): Promise<T[]> {
  const items: T[] = [];
  let params: PageParams = { limit };
  for (;;) {
    const page = await fetchPage(params);
    items.push(...page.items);
    if (page.nextCursor === undefined) {
      return items;
    }
    params = { limit, cursor: page.nextCursor };
  }
}
