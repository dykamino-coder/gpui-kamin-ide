import { afterEach, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import path from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as settle } from 'node:timers/promises'
import { ConnectionManager } from '@kamin/bridge-host/main/ws/kaminide-tab'
import * as metadata from '../../server/src/core/project-sessions/agent-metadata'
import { attachSessionJsonlWatcher } from '../../server/src/core/pty/session-jsonl-wiring'
import type { JsonlWatcher } from '../../server/src/core/pty/jsonl-watcher'
import type { PtySession, SessionConfig } from '../../server/src/core/types/pty'
import type { BrowserWindow } from '@kaminide/host-compat'
import type { ConnectionConfig } from '@kamin/bridge-host/shared/types'

vi.mock('vscode', () => ({ window: { showWarningMessage: vi.fn() } }))
vi.mock('@kamin/bridge-host/main/mcp/permission-manager', () => ({ PermissionManager: class {} }))
vi.mock('@kamin/bridge-host/main/mcp/executor', () => ({ executeTool: vi.fn() }))
vi.mock('../../server/src/core/pty/session-input-coordinator', () => ({}))
vi.mock('../../server/src/core/logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn() }))
vi.mock('../../server/src/core/logging/lifecycle', () => ({ lifecycleLog: vi.fn() }))
vi.mock('../../server/src/core/pty/scheduled-wakeup', () => ({ noteScheduledWakeups: vi.fn() }))
vi.mock('../../server/src/core/pty/session-cli-control', () => ({ sessionCliControl: () => undefined }))
vi.mock('../../server/src/core/pty/session-stats-recorder', () => ({ handleJsonlUserEntry: vi.fn() }))
vi.mock('../../server/src/core/pty/session-jsonl-stats', () => ({ accumulateJsonlStats: vi.fn(), resetJsonlStats: vi.fn() }))
vi.mock('../../server/src/core/conversation/conversation', () => ({ segmentSubagentsDir: vi.fn(), startSegmentPump: vi.fn() }))
vi.mock('../../server/src/core/pty/conversation-sync', () => ({ scheduleConversationSync: vi.fn() }))
vi.mock('../../server/src/core/stats/database/lifecycle', () => ({ getDb: async () => { throw new Error('No stats database in this test') } }))
vi.mock('../../server/src/core/stats/database/session-owners', () => ({ writeSessionToken: vi.fn() }))

const A = '00000000-0000-4000-8000-000000000001'
const B = '00000000-0000-4000-8000-000000000002'

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>(done => { resolve = done })
  return { promise, resolve }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs() })

it.each([
  { phase: 'read', paged: false },
  { phase: 'read', paged: true },
  { phase: 'discovery', paged: false },
  { phase: 'discovery', paged: true },
])('keeps late subagent A out of B after a real-file $phase crosses the main-file switch (paged: $paged)', async ({ phase, paged }) => {
  const dir = await fsp.mkdtemp(path.join(tmpdir(), 'subagent-owner-'))
  vi.stubEnv('KAMIN_CACHE_DIR', path.join(dir, 'cache'))
  const entered = deferred()
  const release = deferred()
  const closed = deferred()
  const publish = vi.fn()
  const manager = new ConnectionManager(
    { serverUrl: 'ws://synthetic', token: 'synthetic' } as ConnectionConfig,
    { isDestroyed: () => false, webContents: { send: publish } } as unknown as BrowserWindow,
    'tab', A,
  )
  const client = (manager as any).session
  client.dispatchMessage({ type: 'session:created', sessionId: 'live' })
  const frames: any[] = []
  const session = {
    id: 'live', state: 'exited', settingsDir: dir,
    ws: { readyState: 1, bufferedAmount: 0, send: (raw: string) => {
      const frame = JSON.parse(raw)
      frames.push(frame)
      client.dispatchMessage(frame)
    } },
  } as unknown as PtySession
  const fileA = path.join(dir, `${A}.jsonl`)
  const fileB = path.join(dir, `${B}.jsonl`)
  const child = (id: string) => path.join(dir, id, 'subagents', 'agent-one.jsonl')
  try {
    await fsp.writeFile(fileA, '')
    await fsp.writeFile(fileB, '')
    await fsp.mkdir(path.dirname(child(A)), { recursive: true })
    await fsp.writeFile(child(A), JSON.stringify({ type: 'assistant', uuid: 'A_ONLY', message: { content: 'late A' } }) + '\n')
    const metaA = child(A).replace('.jsonl', '.meta.json')
    await fsp.writeFile(metaA, JSON.stringify({ agentType: 'worker' }))
    const open = fsp.open.bind(fsp)
    vi.spyOn(fsp, 'open').mockImplementation(async (...args: Parameters<typeof fsp.open>) => {
      const fd = await open(...args)
      if (String(args[0]) === child(A) && phase === 'read') {
        const read = fd.read.bind(fd)
        vi.spyOn(fd, 'read').mockImplementation(async (...readArgs: any[]) => {
          const result = await (read as any)(...readArgs)
          entered.resolve()
          await release.promise
          return result
        })
        const close = fd.close.bind(fd)
        vi.spyOn(fd, 'close').mockImplementation(async () => { await close(); closed.resolve() })
      }
      return fd
    })
    // Pause after the real metadata read, independently of the underlying file API.
    const readMeta = metadata.readSubagentMeta
    vi.spyOn(metadata, 'readSubagentMeta').mockImplementation(async file => {
      const result = await readMeta(file)
      if (file === metaA && phase === 'discovery') {
        entered.resolve()
        await release.promise
      }
      return result
    })
    attachSessionJsonlWatcher(session, { history: paged ? { mode: 'paged' } : undefined } as SessionConfig, 0, { fixedTranscript: fileA, recordCompactLink: vi.fn() })
    const watcher = session.jsonlWatcher as JsonlWatcher
    // Keep the real fixed-file discovery and public switch, but isolate its
    // native subagent directory from the user's ~/.claude/projects tree.
    ;(watcher as any).slugDir = dir
    if (paged) watcher.selectSubagent('one')
    await entered.promise
    expect(manager.getConversationId()).toBe(A)
    expect(watcher.followFixedTranscript(fileB)).toBe(true)
    expect(manager.getConversationId()).toBe(B)
    const boundary = publish.mock.calls.length
    release.resolve()
    if (phase === 'read') await closed.promise
    // Settles after the crossing scan and one more pass for the new owner.
    await watcher.scanSubagents()
    const stale = (watcher as any).subagentWatchers.get(child(A))
    if (stale) await vi.waitFor(() => expect(stale.getLastOffset()).toBeGreaterThan(0))
    client.history.batcher.flushSubagent()
    expect.soft(client.history.cachedSubagentEntries.size).toBe(0)
    expect.soft(publish.mock.calls.slice(boundary).filter(([channel]) => channel === 'jsonl-subagent-entries')).toEqual([])
    expect.soft(frames.filter(f => f.type === 'jsonl:subagent-entries' && f.conversationId === B)).toEqual([])
    expect((watcher as any).subagentWatchers.has(child(A))).toBe(false)

    // A new owner still gets its own child, even with the same agent filename.
    await fsp.mkdir(path.dirname(child(B)), { recursive: true })
    await fsp.writeFile(child(B), JSON.stringify({ type: 'assistant', uuid: 'B_ONLY', message: { content: 'own B' } }) + '\n')
    await watcher.scanSubagents()
    await vi.waitFor(() => expect(client.history.cachedSubagentEntries.size).toBe(1))
    client.history.batcher.flushSubagent()
    expect([...client.history.cachedSubagentEntries].flatMap(([, slot]: [string, any]) => slot.entries.map((entry: any) => entry.uuid))).toEqual(['B_ONLY'])
    expect(frames.filter(f => f.type === 'jsonl:subagent-entries' && f.conversationId === B).flatMap(f => f.entries.map((entry: any) => entry.uuid))).toEqual(['B_ONLY'])
    expect(publish.mock.calls.slice(boundary).filter(([channel]) => channel === 'jsonl-subagent-entries')).toHaveLength(1)

    // The same file name now identifies a new transcript, including offset zero.
    const cached = () => [...client.history.cachedSubagentEntries][0][1].entries
    const oldRevision = cached()[0]._agentRev
    expect(oldRevision).toMatch(/^[0-9a-f]{16}$/)
    const replacement = ['new-1', 'new-2'].map(uuid => JSON.stringify({ type: 'assistant', uuid }) + '\n').join('')
    await fsp.rename(child(B), child(B) + '.previous')
    await fsp.writeFile(child(B), replacement)
    const reader = (watcher as any).subagentWatchers.get(child(B))
    await vi.waitFor(async () => {
      await reader.checkForNew()
      expect(cached().map((row: any) => row.uuid)).toEqual(['new-1', 'new-2'])
    })
    client.history.batcher.flushSubagent()
    expect(cached()[0]._agentRev).not.toBe(oldRevision)
    expect(cached()[1]._agentRev).toBe(cached()[0]._agentRev)
    const latest = publish.mock.calls.filter(([channel]) => channel === 'jsonl-subagent-entries').at(-1)
    expect(latest?.[3]).toEqual(cached())
  } finally {
    release.resolve()
    session.jsonlWatcher?.stop()
    manager.disconnect({ endSession: true })
    await settle(30)
    expect(path.resolve(dir).startsWith(path.resolve(tmpdir()) + path.sep)).toBe(true)
    // A stopped watcher's last read may still be closing a file: retry, never fail on ENOTEMPTY/EBUSY.
    await fsp.rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  }
}, 10_000)
