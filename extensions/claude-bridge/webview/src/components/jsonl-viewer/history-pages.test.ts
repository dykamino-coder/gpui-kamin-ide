import { expect, it } from 'vitest'
import { HistoryPages, HISTORY_PAGE_SIZE } from './history-pages'

it('reads every page in both directions while retaining only two adjacent payloads', () => {
  const page = (i: number) => Array.from({ length: HISTORY_PAGE_SIZE }, (_, j) => i * HISTORY_PAGE_SIZE + j)
  const pages = new HistoryPages(page(0), 1000)
  for (let i = 1; i <= 100; i++) {
    const target = pages.target('older')!
    expect(target.index).toBe(i)
    const rows = pages.accept(i, target.before, i === 100 ? 0 : 1000 - i, page(i))
    expect(rows).toEqual([...page(i), ...page(i - 1)])
  }
  expect(pages.target('older')).toBeUndefined()
  for (let i = 98; i >= 0; i--) {
    const target = pages.target('newer')!
    expect(target.index).toBe(i)
    const rows = pages.accept(i, target.before, i === 0 ? 1000 : 1000 - i, target.records ?? page(i))
    expect(rows).toEqual([...page(i + 1), ...page(i)])
  }
  expect(pages.hasNewer).toBe(false)
})
