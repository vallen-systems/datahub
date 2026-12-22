import type { ListOptions, Page } from '@server/types';

/** The server's `MAX_PAGE_LIMIT` (`server/src/http/page.schema.ts`): `@server` is types-only. */
const MAX_PAGE_LIMIT = 1000;

/** Every item of a list, following `nextCursor` from the first page, which gets no `cursor` key. */
export async function fetchAllPages<T>(fetchPage: (params: ListOptions) => Promise<Page<T>>): Promise<T[]> {
  const items: T[] = [];
  let params: ListOptions = { limit: MAX_PAGE_LIMIT };
  for (;;) {
    const page = await fetchPage(params);
    items.push(...page.items);
    if (page.nextCursor === undefined) {
      return items;
    }
    params = { limit: MAX_PAGE_LIMIT, cursor: page.nextCursor };
  }
}
