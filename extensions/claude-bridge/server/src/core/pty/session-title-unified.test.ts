import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import { forgetManifest, writeManifest } from '../conversation/manifest'
import { slugDirOf } from '../conversation/native-paths'
import type { PtySession } from '../types/pty'
import { attachSessionJsonlWatcher } from './session-jsonl-wiring'
import { FrameSocket } from './testing/frame-socket'

it('names a fresh Claude conversation through its native pump and paged unified watcher', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'claude-unified-title-'))
  const conversation = { id: 'logical-title', dir: path.join(root, 'conversation') }
  const nativeDir = path.join(root, 'native')
  const nativeSlug = slugDirOf(nativeDir)
  const unifiedSlug = slugDirOf(conversation.dir)
  const ws = new FrameSocket()
  const session = {
    id: 'fresh-title',
    engine: 'claude',
    conversation,
    settingsDir: nativeDir,
    tokenId: 'title-test',
    userName: 'tester',
    cwd: '/work',
    ws,
    state: 'running',
    sessionTitle: null,
    cliConversationId: null,
    pendingElicitations: new Map(),
  } as unknown as PtySession
  writeManifest({
    version: 1,
    ...conversation,
    createdAt: new Date().toISOString(),
    active: 0,
    segments: [
      {
        engine: 'claude',
        nativeId: null,
        settingsDir: nativeDir,
        model: null,
        startedAt: new Date().toISOString(),
        pump: { file: null, pos: 0 },
      },
    ],
  })
  fs.mkdirSync(nativeSlug, { recursive: true })
  attachSessionJsonlWatcher(session, { cwd: '/work', history: { mode: 'paged' } }, Date.now(), {
    recordCompactLink: vi.fn(),
    engine: 'claude',
  })
  try {
    const file = path.join(nativeSlug, 'native-title.jsonl')
    fs.writeFileSync(
      file,
      JSON.stringify({
        type: 'user',
        uuid: 'first-user',
        sessionId: 'native-title',
        isSidechain: false,
        message: { role: 'user', content: 'First Claude request' },
      }) + '\n',
    )
    await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'First Claude request')
    fs.appendFileSync(file, JSON.stringify({ type: 'ai-title', aiTitle: 'Engine conversation name' }) + '\n')
    await ws.waitForFrame((m) => m.type === 'session:title' && m.title === 'Engine conversation name')
    fs.appendFileSync(
      file,
      JSON.stringify({
        type: 'user',
        uuid: 'later-user',
        sessionId: 'native-title',
        message: { role: 'user', content: 'Later request must not rename' },
      }) + '\n',
    )
    await ws.waitForFrame((m) => m.type === 'jsonl:entries' && m.entries.some((e: any) => e.uuid === 'later-user'))
    expect(session.sessionTitle).toBe('Engine conversation name')
  } finally {
    session.segmentPump?.stop()
    session.jsonlWatcher?.stop()
    forgetManifest(conversation.dir)
    for (const dir of [root, nativeSlug, unifiedSlug]) fs.rmSync(dir, { recursive: true, force: true })
  }
})
