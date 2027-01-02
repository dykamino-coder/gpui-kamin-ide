import { enqueueState, jsonChunks, replaceFile } from '@kamin/bridge-host/state-writer'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { permissionSelection, type PermissionSelection } from '@kamin/bridge-contracts/permission-policy'
import { workspaceScope } from '@kamin/bridge-host/workspace-credentials'
import { errorText } from '@kamin/bridge-contracts/error-text'

export interface OpenSession {
  id: string
  cwd: string
  chatKey?: string
  continuedFrom?: string[]
  conversationId?: string
  sessionTitle?: string
  workspacePermission?: string
  /** The saved choice with its origin, as the desktop keeps it: without it a
   *  chosen Antigravity 'ask' reads as the old automatic one and is reset. */
  permissionSelection?: PermissionSelection
  engine?: string
  model?: string
  effort?: string
  label: string
  createdAt: string
}

/** Only an unavailable directory can be retried at the next start. A resume
 * from history takes over both the saved membership and the previous draft. */
export class SkippedProjects {
  private readonly records = new Map<string, OpenSession>()
  private readonly warned = new Set<string>()

  remember(tab: OpenSession): void { this.records.set(tab.id, tab) }
  close(id: string): boolean { return this.records.delete(id) }

  async reconcile(live: OpenSession[], transfer: (from: string, to: string) => void | Promise<void>): Promise<OpenSession[]> {
    const byConversation = new Map(live.filter(tab => tab.conversationId).map(tab => [tab.conversationId, tab.id]))
    for (const [id, tab] of this.records) {
      const replacement = tab.conversationId && byConversation.get(tab.conversationId)
      if (!replacement) continue
      try {
        if (replacement !== id) await transfer(id, replacement)
      } catch (error) {
        // Retain the source for another attempt without blocking other chats.
        if (!this.warned.has(id)) console.warn('Could not transfer a saved draft. Keeping the original chat.', error)
        this.warned.add(id)
        continue
      }
      this.records.delete(id)
    }
    return [...live, ...this.records.values()]
  }
}

interface SessionState {
  version: 1
  scope: string
  active: string | null
  tabs: OpenSession[]
}

const MAX_BYTES = 1024 * 1024
const text = (value: unknown, max: number) => typeof value === 'string' && value.length > 0 && value.length <= max
function validTab(tab: any): tab is OpenSession {
  return !!tab && text(tab.id, 128) && text(tab.cwd, 32768) && text(tab.label, 128) &&
    /^#\d+$/.test(tab.label) && Number.isSafeInteger(Number(tab.label.slice(1))) &&
    text(tab.createdAt, 64) && Number.isFinite(Date.parse(tab.createdAt)) &&
    (tab.conversationId === undefined || text(tab.conversationId, 128)) &&
    ['engine', 'model', 'effort', 'workspacePermission'].every(key => tab[key] === undefined || text(tab[key], 256)) &&
    (tab.sessionTitle === undefined || typeof tab.sessionTitle === 'string' && tab.sessionTitle.length <= 65536)
}

function project(tab: OpenSession): OpenSession {
  const { id, cwd, label, createdAt } = tab
  const result: OpenSession = { id, cwd, label, createdAt }
  for (const key of ['conversationId', 'sessionTitle', 'workspacePermission', 'engine', 'model', 'effort'] as const) {
    if (tab[key] !== undefined) result[key] = tab[key]
  }
  if (typeof tab.chatKey === 'string' && /^conversation-[a-f0-9-]{36}$/.test(tab.chatKey)) result.chatKey = tab.chatKey
  if (!result.chatKey && Array.isArray(tab.continuedFrom))
    result.continuedFrom = tab.continuedFrom.filter(id => text(id, 128))
  // Only a well-formed choice is kept; anything else restores as before.
  const selection = permissionSelection(tab.permissionSelection)
  if (selection) result.permissionSelection = selection
  return result
}

/** Host-owned open set, independent of browser lifetime and renderer pin/order state. */
export class WorkspaceSessionState {
  /** `drafts`: the chat each kept draft is in now, and why its own did not open. */
  readonly recovery = { skipped: 0, reasons: {} as Record<string, number>, drafts: {} as Record<string, string>, notices: [] as string[] }
  private readonly file: string
  private readonly scope: string
  private last?: { key: string; stamp?: string }
  private checked = false
  private writable = true

  constructor(storage: string, root: string, serverUrl: string, token: string,
    private readonly report: (message: string) => void = message => console.warn(`[workspace sessions] ${message}`)) {
    this.file = path.join(storage, 'workspace-sessions.json')
    // Neither connection credentials nor a reusable bearer are written to disk.
    this.scope = workspaceScope(root, serverUrl, token)
  }

  get canPersist(): boolean { return this.writable }

  recordSkippedSession(id: string, reason: string): void {
    this.recovery.skipped++
    this.recovery.reasons[reason] = (this.recovery.reasons[reason] ?? 0) + 1
    this.report(`Skipped ${JSON.stringify(id)}: ${reason}`)
  }

  recordKeptDraft(chat: string, reason: string): void {
    this.recovery.drafts[chat] = reason
    this.report(`An unsent draft is now in ${JSON.stringify(chat)}`)
  }

  private notice(message: string): void {
    this.recovery.notices.push(message)
    this.report(message)
  }

  load(): Pick<SessionState, 'active' | 'tabs'> {
    this.last = undefined
    this.keys = new Map()
    this.committed = new Map()
    this.recovery.skipped = 0
    this.recovery.reasons = {}
    this.recovery.drafts = {}
    this.recovery.notices = []
    const empty = { active: null, tabs: [] }
    this.checked = true
    this.writable = false
    let missing = 0
    for (const file of [this.file, `${this.file}.bak`]) {
      try {
        if (fs.statSync(file).size > MAX_BYTES) throw new Error('Snapshot exceeds 1 MiB')
        const state = JSON.parse(fs.readFileSync(file, 'utf8'))
        if (!state || state.version !== 1 || !Array.isArray(state.tabs) || typeof state.scope !== 'string' ||
          !/^[a-f0-9]{64}$/.test(state.scope)) throw new Error('Invalid snapshot envelope')
        if (state.scope !== this.scope) { this.writable = true; return empty }
        const ids = new Set<string>()
        const tabs: OpenSession[] = []
        for (const [index, tab] of state.tabs.entries()) {
          const id = typeof tab?.id === 'string' ? tab.id.slice(0, 128) : `row ${index}`
          if (!validTab(tab) || ids.has(tab.id) || tabs.length >= 500) {
            this.recordSkippedSession(id, ids.has(tab?.id) ? 'duplicate ID' : !validTab(tab) ? 'invalid session record' : '500-tab capacity exceeded')
            continue
          }
          ids.add(tab.id)
          tabs.push(project(tab))
        }
        const active = state.active === null ? null : ids.has(state.active) ? state.active as string : tabs[0]?.id ?? null
        if (state.active !== active) this.notice('Active session unavailable; selected first readable session')
        this.writable = true
        this.keys = new Map(tabs.map(tab => [tab.id, tab.chatKey]))
        this.committed = new Map(tabs.map(tab => [tab.id, tab.conversationId]))
        if (file !== this.file) this.notice('Recovered sessions from last readable backup')
        return { active, tabs }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          missing++
        } else this.notice(`Cannot read ${path.basename(file)}: ${errorText(error)}`)
      }
    }
    if (missing === 2) this.writable = true
    else this.notice('Session persistence disabled to preserve unreadable source; saved tab count is unknown')
    return empty
  }

  private async stamp(bytes: number): Promise<string | undefined> {
    const stat = async (file: string) => {
      try { return await fs.promises.stat(file) }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error }
    }
    const [main, backup] = await Promise.all([stat(this.file), stat(this.file + '.bak')])
    if (main?.size !== bytes || backup?.size !== bytes) return
    return [main, backup].map(s => [s.ino, s.size, s.mtimeMs, s.ctimeMs].join(':')).join('/')
  }

  private snapshot(tabs: OpenSession[], active: string | null): SessionState {
    if (tabs.length > 500 || tabs.some(tab => !validTab(tab)) || new Set(tabs.map(tab => tab.id)).size !== tabs.length ||
        (active !== null && !tabs.some(tab => tab.id === active))) throw new Error('Invalid session snapshot; existing data preserved')
    return { version: 1, scope: this.scope, active, tabs: tabs.map(project) }
  }

  save(tabs: OpenSession[], active: string | null, reconcile?: (live: OpenSession[]) => Promise<OpenSession[]>): Promise<void> {
    const snapshot = this.snapshot(tabs, active)
    if (!this.checked) this.load()
    if (!this.writable) throw new Error('Unreadable session snapshot; refusing to overwrite recovery data')
    return enqueueState(this.file, async () => {
      // Transfer a recovered chat's draft before dropping its old id from
      // membership. Running inside the queue keeps a slow transfer in order.
      const state = reconcile ? this.snapshot(await reconcile(snapshot.tabs), active) : snapshot
      await this.commit(state)
      this.keys = new Map(state.tabs.map(tab => [tab.id, tab.chatKey]))
      this.committed = new Map(state.tabs.map(tab => [tab.id, tab.conversationId]))
    }, this)
  }

  // Only the actual writer knows which of several queued snapshots won.
  keys: ReadonlyMap<string, string | undefined> = new Map()
  committed: ReadonlyMap<string, string | undefined> = new Map()

  private async commit(state: SessionState) {
    let serialized = '', bytes = 0
    for await (const part of jsonChunks(state)) {
      bytes += Buffer.byteLength(part)
      if (bytes > MAX_BYTES) throw new Error('Session snapshot exceeds 1 MiB; existing data preserved')
      serialized += part
    }
    // List and selection events often project to the same durable state.
    // Verify on the first repeat, so actual tab switches need no extra I/O.
    const key = bytes <= 32768 ? serialized : createHash('sha256').update(serialized).digest('base64url')
    if (this.last?.key === key) {
      const stamp = await this.stamp(bytes)
      if (stamp && this.last.stamp === stamp) return
      if (stamp && await fs.promises.readFile(this.file, 'utf8') === serialized && await fs.promises.readFile(this.file + '.bak', 'utf8') === serialized) {
        this.last.stamp = stamp
        return
      }
    }
    this.last = undefined
    // An interrupted second replacement leaves a complete backup.
    await replaceFile(this.file + '.bak', serialized)
    await replaceFile(this.file, serialized)
    this.last = { key }
  }
}
