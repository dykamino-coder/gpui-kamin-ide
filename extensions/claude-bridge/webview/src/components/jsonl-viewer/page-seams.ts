/** Rows of two pages stand as far apart as two rows of one: their margins share the
 *  space. A page that keeps a reserved height holds the margins of its rows inside,
 *  and beside a drawn page the space was that of both. It closed as the page took its
 *  height, and the rows moved. Such a page gives up the shared part here. */
export function closeSeams(pages: HTMLElement): void {
  for (const page of pages.children as HTMLCollectionOf<HTMLElement>) {
    const rows = page.firstElementChild
    if (!page.dataset.loaded || !(rows instanceof HTMLElement)) continue
    const reserved = page.style.contain !== ''
    const box = page.getBoundingClientRect()
    const inner = rows.getBoundingClientRect()
    const shared = (inside: number, outside: number | undefined): string =>
      reserved && outside !== undefined ? `${-Math.max(0, Math.min(inside, outside))}px` : ''
    const [first, last] = [rows.firstElementChild, rows.lastElementChild]
    const above = page.previousElementSibling?.getBoundingClientRect().bottom
    const below = page.nextElementSibling?.getBoundingClientRect().top
    rows.style.marginTop = first ? shared(first.getBoundingClientRect().top - inner.top, above === undefined ? above : box.top - above) : ''
    rows.style.marginBottom = last ? shared(inner.bottom - last.getBoundingClientRect().bottom, below === undefined ? below : below - box.bottom) : ''
  }
}