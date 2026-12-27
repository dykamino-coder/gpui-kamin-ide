import 'reflect-metadata'
import type { ConversationRef } from '../conversation/conversation-ref'
import type { PtySession } from '../types/pty'
import { startSegmentPump } from '../conversation/running-segment'
import { it, expect, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { randomUUID } from 'node:crypto'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { UnifiedLog } from '../conversation/unified-log'
import { loadManifest, saveManifest, activeSegment, resetManifestCacheForTests } from '../conversation/manifest'
import { slugDirOf, transcriptPathOf } from '../conversation/native-paths'
import { forkSharedLog } from './fork-shared-log'
let tmp: string
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'branch-recheck-'))
  vi.stubEnv('HOME', tmp)
  vi.stubEnv('USERPROFILE', tmp)
})
afterEach(() => {
  UnifiedLog.resetForTests()
  resetManifestCacheForTests()
  vi.unstubAllEnvs()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 6 })
})
function fixture() {
  const id = randomUUID(),
    native = randomUUID(),
    settingsDir = path.join(tmp, 'native'),
    ref = { id, dir: path.join(tmp, id) }
  const row = (text: string) => ({
    type: 'user',
    sessionId: native,
    uuid: randomUUID(),
    message: { role: 'user', content: text },
  })
  const a = row('FIRST'),
    b = row('LATER')
  const lines = (rows: unknown[]) => rows.map((x) => JSON.stringify(x) + '\n').join('')
  for (const d of [ref.dir, settingsDir]) {
    expect(slugDirOf(d).startsWith(tmp)).toBe(true)
    for (const f of [d, slugDirOf(d)]) fs.mkdirSync(f, { recursive: true })
  }
  const nativeFile = transcriptPathOf(settingsDir, native)
  fs.writeFileSync(nativeFile, lines([a, b]))
  fs.writeFileSync(unifiedLogPath(ref), lines([{ ...row('PRELUDE'), engine: 'codex' }, a, b]))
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
        pump: { file: nativeFile, pos: fs.statSync(nativeFile).size },
      },
    ],
  })
  const branch = async (source: ConversationRef, rows: ReturnType<typeof row>[], suffix = false) => {
    const child = randomUUID()
    const next = rows.map((r) => ({
      ...r,
      sessionId: child,
      uuid: randomUUID(),
      forkedFrom: { sessionId: r.sessionId, messageUuid: r.uuid },
    }))
    const file = transcriptPathOf(settingsDir, child)
    fs.writeFileSync(file, lines(suffix ? [...next, { ...row('ONLY-BRANCH'), sessionId: child }] : next))
    const session = { conversation: source, state: 'running', settingsDir } as PtySession
    const fork = (await forkSharedLog(session, child, true))!
    const seg = activeSegment(loadManifest(fork.dir)!)
    return {
      next,
      fork,
      shown: fs.readFileSync(unifiedLogPath(fork), 'utf8'),
      remaining: fs.readFileSync(file).subarray(seg.pump.pos).toString(),
    }
  }
  return { branch, a, b, ref }
}
it.each([1, 2, 3])('earlier fork at FIRST, depth %i', async (depth) => {
  const { branch, a, b, ref } = fixture()
  const { fork, next } = await branch(ref, [a, b])
  let source = depth === 1 ? ref : fork
  let rows = depth === 1 ? [a, b] : next
  if (depth === 3) {
    const copy = await branch(source, rows)
    source = copy.fork
    rows = copy.next
  }
  UnifiedLog.resetForTests()
  resetManifestCacheForTests()
  const { shown } = await branch(source, rows.slice(0, 1))
  expect(shown).toContain('PRELUDE')
  expect(shown).toContain('FIRST')
  expect(shown).not.toContain('LATER')
})
it('first new row is either copied or available to pump', async () => {
  const { branch, a, ref } = fixture()
  const { shown, remaining, fork } = await branch(ref, [a], true)
  expect(shown + remaining).toContain('ONLY-BRANCH')
  startSegmentPump(fork)!.stop()
  UnifiedLog.resetForTests()
  startSegmentPump(fork)!.stop()
  const cold = fs.readFileSync(unifiedLogPath(fork), 'utf8')
  expect(cold.match(/ONLY-BRANCH/g)).toHaveLength(1)
  expect(cold).not.toContain('LATER')
})
it('never assumes an unrecognized copy inherited the entire source', async () => {
  const { branch, a, ref } = fixture()
  const { shown, remaining } = await branch(ref, [{ ...a, uuid: randomUUID() }])
  expect(remaining).toContain('FIRST')
  expect(shown).not.toContain('LATER')
})
