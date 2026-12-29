import 'reflect-metadata'
import type { PtySession } from '../types/pty'
import { it, expect, vi, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID as id } from 'node:crypto'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { UnifiedLog } from '../conversation/unified-log'
import { saveManifest, resetManifestCacheForTests } from '../conversation/manifest'
import { slugDirOf, transcriptPathOf } from '../conversation/native-paths'
import { followReportedChat } from './leave-conversation'
vi.mock('../conversation/segment-restore', () => ({ archiveConversation: async () => {} }))
vi.mock('./conversation-sync', () => ({ scheduleConversationSync: () => {} }))
afterEach(() => {
  UnifiedLog.resetForTests()
  resetManifestCacheForTests()
})
const lines = (...rows: unknown[]) => rows.map((x) => JSON.stringify(x) + '\n').join('')
it.each(['duplicate', 'nested', 'rotation', 'concurrent'])('%s after a partial fork', async (mode) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fork-'))
  vi.stubEnv('HOME', tmp)
  vi.stubEnv('USERPROFILE', tmp)
  const settingsDir = path.join(tmp, 'native'),
    ref = { dir: path.join(tmp, 'shared'), id: id() },
    native = id(),
    child = id()
  for (const d of [ref.dir, settingsDir]) for (const f of [d, slugDirOf(d)]) fs.mkdirSync(f, { recursive: true })
  const file = (name: string) => transcriptPathOf(settingsDir, name)
  const row = (sessionId: string, content: string) => ({
    type: 'user',
    sessionId,
    uuid: id(),
    message: { role: 'user', content },
  })
  const copy = (a: ReturnType<typeof row>, sessionId: string) => ({
    ...a,
    sessionId,
    uuid: id(),
    forkedFrom: { sessionId: a.sessionId, messageUuid: a.uuid },
  })
  const a = row(native, 'FIRST'),
    b = row(native, 'LATER'),
    c = copy(a, child),
    own = row(child, 'OWN')
  fs.writeFileSync(file(native), lines(a, b))
  fs.writeFileSync(unifiedLogPath(ref), lines({ ...row(native, 'PRELUDE'), engine: 'codex' }, a, b))
  const startedAt = new Date().toISOString()
  saveManifest({
    version: 1,
    ...ref,
    createdAt: startedAt,
    active: 0,
    segments: [
      {
        engine: 'claude',
        settingsDir,
        nativeId: native,
        model: null,
        startedAt,
        pump: { file: file(native), pos: fs.statSync(file(native)).size },
      },
    ],
  })
  const s = {
    conversation: ref,
    engine: 'claude',
    state: 'running',
    settingsDir,
    id: id(),
    cliConversationId: ref.id,
  } as PtySession
  const report = async (kind: string, n: string) => {
    await followReportedChat(s, kind, n)
    s.segmentPump?.flush()
  }
  try {
    fs.writeFileSync(file(child), lines(c, own))
    if (mode === 'concurrent') await Promise.all([report('fork', child), report('fork', child)])
    else await report('fork', child)
    const branch = s.conversation!.id
    if (mode === 'duplicate' || mode === 'concurrent') {
      await report('fork', child)
      expect(s.conversation!.id).toBe(branch)
    } else if (mode === 'nested') {
      const next = id()
      fs.writeFileSync(file(next), lines(copy(c, next), row(next, 'NEXT')))
      await report('fork', next)
      const newest = s.conversation!.id
      await report('fork', child)
      expect(s.conversation!.id).toBe(newest)
    } else {
      const next = id()
      fs.writeFileSync(
        file(next),
        lines(c, own, { ...row(next, 'COMPACT'), type: 'system', subtype: 'compact_boundary' }),
      )
      fs.utimesSync(file(next), new Date(), new Date(Date.now() + 5000))
      await report('compact', next)
      s.segmentPump?.stop()
    }
    const log = fs.readFileSync(unifiedLogPath(s.conversation!), 'utf8')
    expect.soft(log).toContain('PRELUDE')
    expect.soft(log).not.toContain('LATER')
    expect.soft(log.match(/FIRST/g)).toHaveLength(1)
    if (mode === 'rotation') expect.soft(log).toContain('COMPACT')
    if (mode === 'nested') {
      expect.soft(log).toContain('NEXT')
      expect.soft(log).not.toContain('OWN')
    } else expect.soft(log.match(/OWN/g)).toHaveLength(1)
  } finally {
    s.segmentPump?.stop(true)
    UnifiedLog.resetForTests()
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
  }
})
