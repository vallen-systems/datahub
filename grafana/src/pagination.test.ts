import type { Cursor } from '@server/types';
import { fetchAllPages } from './pagination';

test('follows nextCursor across pages, with no cursor key on the first', async () => {
  const fetchPage = jest
    .fn()
    .mockResolvedValueOnce({ items: [1, 2], nextCursor: 'Mg' as Cursor })
    .mockResolvedValueOnce({ items: [3] });

  expect(await fetchAllPages(fetchPage, 2)).toEqual([1, 2, 3]);
  expect(fetchPage.mock.calls).toEqual([[{ limit: 2 }], [{ limit: 2, cursor: 'Mg' }]]);
});
