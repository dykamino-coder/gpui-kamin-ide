// The history block a joining engine's first turn carries is delivered once:
// two messages prepared before either is accepted must not both carry it.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { acknowledgeTurnContext, peekTurnContext, releaseTurnContext, returnTurnContext } from './turn-context'
import { resetManifestCacheForTests, saveManifest, type ConversationManifest } from './manifest'

const dirs: string[] = []
afterEach(() => {
  resetManifestCacheForTests()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

function conversation(pendingContextSubmissionId: string | null = null) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'turn-context-'))
  dirs.push(dir)
  const manifest: ConversationManifest = {
    version: 1,
    id: 'chat',
    dir,
    createdAt: new Date(0).toISOString(),
    active: 0,
    segments: [
      {
        engine: 'codex',
        nativeId: 'thread',
        settingsDir: dir,
        model: null,
        startedAt: new Date(0).toISOString(),
        pump: { file: null, pos: 0 },
        pendingContext: 'history',
        pendingContextSubmissionId,
      },
    ],
  }
  saveManifest(manifest)
  return { id: 'chat', dir }
}

it('gives the pending history to one of two messages prepared together, then to the next after a release', () => {
  const ref = conversation()
  expect(peekTurnContext(ref, 'first')).toBe('history')
  expect(peekTurnContext(ref, 'second')).toBeNull()
  // The same message prepared again (a retry) still carries it.
  expect(peekTurnContext(ref, 'first')).toBe('history')
  releaseTurnContext(ref, 'first')
  expect(peekTurnContext(ref, 'second')).toBe('history')
  acknowledgeTurnContext(ref, 'history')
  expect(peekTurnContext(ref, 'third')).toBeNull()
})

it('lets a new message take history bound to a message from before a restart', () => {
  const ref = conversation('lost-before-restart')
  expect(peekTurnContext(ref, 'after-restart')).toBe('history')
  expect(peekTurnContext(ref, 'another')).toBeNull()
})

it('gives the history to the next message once the one that carried it left the conversation', () => {
  const ref = conversation()
  peekTurnContext(ref, 'first')
  acknowledgeTurnContext(ref, 'history')
  expect(returnTurnContext(ref, 'history')).toBe(true)
  expect(peekTurnContext(ref, 'second')).toBe('history')
  // A handoff that waits already holds the whole conversation.
  expect(returnTurnContext(ref, 'older history')).toBe(true)
  expect(peekTurnContext(ref, 'second')).toBe('history')
  expect(returnTurnContext({ id: 'none', dir: path.join(ref.dir, 'none') }, 'history')).toBe(false)
})
