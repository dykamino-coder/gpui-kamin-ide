import { messageFilePrompt } from '@kamin/bridge-submissions'

type Row = { uuid?: string; __uuids?: string[]; _pos?: number; _ord?: number; type?: string; sentAsFile?: boolean }

export function rowKey(row: Row): string | undefined {
  if (typeof row._pos === 'number') return 'p' + row._pos
  return typeof row._ord === 'number' ? 'o' + row._ord : undefined
}

/** Merged answers remember every UUID. Only rows without one use the position. */
export function replayKeys(rows: readonly Row[]) {
  const seen = new Set<string>()
  const keys = new Set<string>()
  for (const row of rows) {
    if (row.__uuids?.length) {
      for (const id of row.__uuids) seen.add(id)
    } else if (row.uuid) seen.add(row.uuid)
    else {
      const key = rowKey(row)
      if (key !== undefined) keys.add(key)
    }
  }
  return { seen, keys }
}

/** Allocate only for a repeated restored row. A receipt may arrive in the same
 *  batch as its replacement. Scan each held row at most once per batch. */
export class FileReceiptIndex {
  private scanned = 0
  private byKey = new Map<string, number>()

  take(rows: readonly Row[], restored: Row): number | undefined {
    if (!restored.sentAsFile) return
    const key = receiptKey(restored)
    if (!key) return
    for (; this.scanned < rows.length; this.scanned++) {
      const row = rows[this.scanned]!
      if (!messageFilePrompt(row)) continue
      const id = receiptKey(row)
      if (id) this.byKey.set(id, this.scanned)
    }
    const index = this.byKey.get(key)
    if (index === undefined || rows[index]?.type !== restored.type) return
    this.byKey.delete(key)
    return index
  }
}

// A UUID can itself look like a position. Replay ordinals are not stable.
function receiptKey(row: Row): string | undefined {
  return row.uuid ? 'u' + row.uuid : typeof row._pos === 'number' ? 'p' + row._pos : undefined
}
