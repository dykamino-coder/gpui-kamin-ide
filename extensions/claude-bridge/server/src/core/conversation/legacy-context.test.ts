import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, expect, it } from 'vitest'
import { prepareDelivery } from './continuation'
import { buildHandoff } from '../engine/handoff'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { LogItem } from './unified-log'
import { legacyContextReceipts } from './legacy-context'
import type { ConversationManifest } from './manifest'

const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']
const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const source = { conversationId: 'chat', engine: 'claude' as const, model: null, target: 'codex' as const }
const block = buildHandoff(
  [{ type: 'user', message: { role: 'user', content: 'Earlier request' } } as JsonlEntry],
  source,
)!.text
const text = `Question\n\n${block}`
const row = (uuid: string, engine: AgentEngineId, content: unknown): LogItem => ({
  offset: 0,
  end: 100,
  entry: { uuid, type: 'user', engine, sessionId: 'native', message: { role: 'user', content } } as JsonlEntry,
})

it.each(engines)('discovers and caches the exact legacy injection from the first %s native turn', (engine) => {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'bridge-legacy-context-'))
  dirs.push(dir)
  const file = path.join(dir, 'transcript.jsonl')
  const entries = [row('injected', engine, text).entry, row('literal', engine, text).entry]
  fs.writeFileSync(file, entries.map((e) => JSON.stringify(e)).join('\n') + '\n')
  const manifest: ConversationManifest = {
    version: 1,
    id: 'chat',
    dir,
    active: 0,
    createdAt: '',
    segments: [
      {
        engine,
        nativeId: 'native',
        model: null,
        settingsDir: dir,
        startedAt: '',
        pump: { file: null, pos: 0 },
        logStart: 0,
        contextBytes: Buffer.byteLength(block),
      },
    ],
  }
  const receipts = legacyContextReceipts(manifest, file)
  expect(receipts).toEqual([
    {
      engine,
      nativeId: 'native',
      uuid: 'injected',
      bytes: Buffer.byteLength(block),
      sha256: createHash('sha256').update(block).digest('hex'),
    },
  ])
  // The receipt survives cleared legacy accounting and does not reread a
  // historical transcript during every background delivery.
  manifest.segments[0]!.contextBytes = 0
  fs.writeFileSync(file, '')
  expect(legacyContextReceipts(manifest, file)).toEqual(receipts)
})

it.each(engines.flatMap((engine) => [false, true].map((array) => ({ engine, array }))))(
  'migrates only the proven legacy injection: $engine, array=$array',
  ({ engine, array }) => {
    const legacyContexts = [
      {
        engine,
        nativeId: 'native',
        uuid: 'injected',
        bytes: Buffer.byteLength(block),
        sha256: createHash('sha256').update(block).digest('hex'),
      },
    ]
    const items = [row('injected', engine, array ? [{ type: 'text', text }] : text), row('literal', engine, text)]
    const delivery = prepareDelivery(null, items, { ...source, legacyContexts } as typeof source, undefined)
    expect(delivery.items[0]!.entry.message!.content).toEqual(array ? [{ type: 'text', text: 'Question' }] : 'Question')
    expect(delivery.items[1]!.entry.message!.content).toBe(text)
    expect(prepareDelivery(null, delivery.items, { ...source, legacyContexts } as typeof source, undefined)).toEqual(
      delivery,
    )
    expect(items[0]!.entry.message!.content).toEqual(array ? [{ type: 'text', text }] : text)
  },
)
