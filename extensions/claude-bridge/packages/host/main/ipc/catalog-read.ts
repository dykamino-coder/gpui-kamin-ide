import fs from 'node:fs'

// All catalog roots share one file descriptor budget, including concurrent
// settings and conversation scans. Pass a released slot directly to its waiter.
const waiting: Array<() => void> = []
let available = 16

export async function readCatalogText(file: string): Promise<string | null> {
  if (available) available--
  else await new Promise<void>(resolve => waiting.push(resolve))
  try {
    return await fs.promises.readFile(file, 'utf-8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
    throw error
  } finally {
    const next = waiting.shift()
    if (next) next()
    else available++
  }
}

/** До четырёх независимых обходов. Сохраняем порядок без очереди на весь каталог в libuv. */
export async function catalogRows<T, R>(items: readonly T[], read: (item: T, index: number) => Promise<R>, lanes: 1 | 4 = 4): Promise<R[]> {
  const rows: R[] = []
  const entries = items.entries()
  const next = async () => {
    for (const [index, item] of entries) rows[index] = await read(item, index)
  }
  await Promise.all(Array.from({ length: Math.min(lanes, items.length) }, next))
  return rows
}
