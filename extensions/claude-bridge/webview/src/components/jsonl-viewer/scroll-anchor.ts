// Нижняя видимая строка и её смещение сохраняют позицию при расширении окна истории.

export interface ScrollAnchor {
  key: string
  /** Row top minus viewport top, in px (negative when the row starts above it). */
  offset: number
}

/** Attribute that carries a drawn row's key. */
export const ROW_KEY_ATTR = 'data-row-key'

type Keyed = { uuid?: string | null; message?: { id?: string | null } | null; _ord?: number }

/** The stable key of a stored or drawn row. */
export function rowKey(entry: unknown): string | null {
  const e = entry as Keyed
  return e.uuid ?? e.message?.id ?? (typeof e._ord === 'number' ? `ord:${e._ord}` : null)
}

type Box = { top: number; bottom: number }
type RowEl = { getAttribute(name: string): string | null; getBoundingClientRect(): Box }
type Host = { getBoundingClientRect(): Box }
type Rows = { querySelectorAll(selector: string): ArrayLike<RowEl> }

/** Нижняя видимая строка: двоичный поиск читает O(log n) прямоугольников. */
export function captureAnchor(host: Host, container: Rows): ScrollAnchor | null {
  const rows = container.querySelectorAll(`[${ROW_KEY_ATTR}]`)
  if (rows.length === 0) return null
  const box = host.getBoundingClientRect()
  let lo = 0
  let hi = rows.length - 1
  let found = -1
  while (lo <= hi) {
    const mid = (lo + hi) >> 1
    if (rows[mid]!.getBoundingClientRect().top < box.bottom) {
      found = mid
      lo = mid + 1
    } else hi = mid - 1
  }
  if (found < 0) return null
  const row = rows[found]!
  if (row.getBoundingClientRect().bottom <= box.top) return null
  const key = row.getAttribute(ROW_KEY_ATTR)
  return key == null ? null : { key, offset: row.getBoundingClientRect().top - box.top }
}

/** Put the anchored row back at its offset. False when the row is not drawn. */
export function restoreAnchor(host: Host & { scrollTop: number }, container: Rows, anchor: ScrollAnchor): boolean {
  const rows = container.querySelectorAll(`[${ROW_KEY_ATTR}]`)
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!
    if (row.getAttribute(ROW_KEY_ATTR) !== anchor.key) continue
    host.scrollTop += row.getBoundingClientRect().top - host.getBoundingClientRect().top - anchor.offset
    return true
  }
  return false
}

/** A render cap that draws the anchored row and a viewport's worth above it.
 *  Counted in stored rows, which is at least the drawn rows from the anchor on. */
export function anchorWindowCap(entries: ReadonlyArray<unknown>, key: string, initialCap: number): number {
  // A drawn row may stand for stored rows: a folded turn's steps
  // ("steps-<first>") or a tool burst ("tool-group-<first>"); find its first.
  const stored = key.replace(/^steps-/, '').replace(/^tool-group-/, '')
  for (let i = entries.length - 1; i >= 0; i--) {
    if (rowKey(entries[i]) === stored) return Math.max(initialCap, entries.length - i + initialCap)
  }
  return initialCap
}
