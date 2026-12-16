/** [fromTs, toTs). The first archive has an empty start, just like live history. */
export type HistoryRange = Readonly<{ fromTs: string; toTs: string }>

export function matchesRange(expected: HistoryRange | undefined, page: Partial<HistoryRange>): boolean {
  return (page.fromTs ?? '') === (expected?.fromTs ?? '') && (page.toTs ?? '') === (expected?.toTs ?? '')
}
