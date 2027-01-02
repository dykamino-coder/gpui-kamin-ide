//! Только состояние вкладок между полными сохранениями. Один писатель с JsonStore.
import { createHash, randomUUID } from "node:crypto"
import { readFileSync } from "node:fs"
import { open, rm } from "node:fs/promises"
import { join } from "node:path"
import type { Persisted } from "./seed-sessions.js"
import { ticket } from "./strip-action.js"

const digest = (bytes: Buffer | string) => createHash("sha256").update(bytes).digest("hex")
const IDLE_MS = 60_000
const MAX_BYTES = 1_048_576
const HASH_LENGTH = 64
const PRIVATE = 0o600
interface Tab { id: string; open: boolean; lastOpened: number }
type Entry = Pick<Persisted, "activeSessionId" | "activeRevision" | "stripReceipt"> & { tabs: Tab[] }

export class TabJournal {
  private readonly path: string
  private base = ""
  private offset = 0
  private full = false
  private appending = false
  private readonly tabs = new Map<string, Tab>()
  private idle?: ReturnType<typeof setTimeout>

  constructor(dir: string) {
    this.path = join(dir, "sessions.tabs")
  }

  load(state: Persisted, bytes: Buffer | undefined): boolean {
    if (!bytes) return false
    this.base = digest(bytes)
    let data: Buffer
    try { data = readFileSync(this.path) }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return false
      throw error
    }
    const byId = new Map(state.sessions.map(row => [row.id, row]))
    // Учитываем только непрерывный префикс с целыми строками. При повторном
    // открытии после 1.1.13 хеш изменённого снимка уже другой.
    this.offset = 0
    while (this.offset < data.length) {
      const end = data.indexOf("\n", this.offset)
      if (end < 0) break
      const line = data.subarray(this.offset, end).toString()
      const body = line.slice(HASH_LENGTH + 1)
      if (line.slice(0, HASH_LENGTH) !== digest(`${this.base}:${String(this.offset)}:${body}`)) break
      let entry: Entry | null
      try { entry = JSON.parse(body) as Entry | null } catch { break }
      if (!entry || !Array.isArray(entry.tabs) ||
          !(entry.activeSessionId === null || byId.has(entry.activeSessionId)) ||
          !Number.isSafeInteger(entry.activeRevision) ||
          (entry.stripReceipt !== undefined && !ticket(entry.stripReceipt)) ||
          !entry.tabs.every((t: Tab | null) => t && byId.has(t.id) && typeof t.open === "boolean" && Number.isFinite(t.lastOpened))) break
      for (const t of entry.tabs) {
        const row = byId.get(t.id)
        if (row) { row.open = t.open; row.lastOpened = t.lastOpened }
      }
      state.activeSessionId = entry.activeSessionId
      state.activeRevision = entry.activeRevision ?? 0
      if (entry.stripReceipt) state.stripReceipt = entry.stripReceipt
      this.offset = end + 1
    }
    return this.offset > 0
  }

  schedule(checkpoint: () => void): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(checkpoint, IDLE_MS)
    this.idle.unref()
  }

  change(state: Persisted, ids?: readonly string[]): void {
    clearTimeout(this.idle)
    if (!ids) { this.checkpoint(); return }
    for (const id of ids) {
      const row = state.sessions.find(s => s.id === id)
      if (row) this.tabs.set(id, { id, open: !!row.open, lastOpened: row.lastOpened })
    }
  }

  checkpoint(): boolean {
    clearTimeout(this.idle)
    this.full = true
    this.tabs.clear()
    return this.appending || this.offset > 0
  }

  append(state: Persisted): Promise<void> | undefined {
    if (this.full || !this.base || this.offset >= MAX_BYTES) return
    const { activeSessionId, activeRevision = 0, stripReceipt } = state
    const body = JSON.stringify({ activeSessionId, activeRevision, stripReceipt, tabs: [...this.tabs.values()] })
    this.tabs.clear()
    const checksum = digest(`${this.base}:${String(this.offset)}:${body}`)
    this.appending = true
    return this.write(Buffer.from(`${checksum} ${body}\n`)).finally(() => { this.appending = false })
  }

  private async write(line: Buffer): Promise<void> {
    const start = this.offset
    const file = await open(this.path, start ? "r+" : "w", PRIVATE)
    try {
      // Срезаем оборванный хвост до добавления, никогда не трогаем целые строки.
      if (start) {
        const { size } = await file.stat()
        if (size < start) throw new Error("Missing tab history")
        if (size > start) await file.truncate(start)
      }
      const { bytesWritten } = await file.write(line, 0, line.length, start)
      if (bytesWritten !== line.length) throw new Error("Incomplete tab save")
      await file.sync()
      this.offset = start + line.length
    } finally { await file.close() }
  }

  snapshot(state: Persisted): string {
    clearTimeout(this.idle)
    this.tabs.clear()
    this.full = false
    // Даже если все поля вернулись к прежним значениям, старые строки
    // не должны ожить при остановке между rename и удалением журнала.
    const text = JSON.stringify({ ...state, tabCheckpoint: randomUUID() })
    this.base = digest(text)
    this.offset = 0
    return text
  }

  async saved(): Promise<void> {
    await rm(this.path, { force: true }).catch(() => undefined)
  }
}
