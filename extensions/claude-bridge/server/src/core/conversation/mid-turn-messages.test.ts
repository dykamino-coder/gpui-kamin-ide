import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { buildHandoff } from '../engine/handoff'
import type { HandoffSource } from '../engine/handoff-source'
import { digestOf } from '../engine/transcript-digest'
import { steps } from '../pty/antigravity-import-steps'
import { claudeContinuation, claudeRecords } from '../pty/claude-journal'
import { codexItems } from '../pty/codex-continuation'
import type { ConversationContinuation } from './continuation'
import { unifiedLogPath } from './conversation-ref'
import { readLogEntries, type LogItem } from './log-read'
import { activeSegment, resetManifestCacheForTests } from './manifest'
import { nativeTranscriptPath } from './native-paths'
import { portableTurns } from './portable-turns'
import { prepareDelivery } from './prepare-delivery'
import { startSegmentPump } from './running-segment'
import { commitSwitch } from './switch-commit'
import { planSwitch } from './switch-plan'
import { hasTurns } from './turn-entries'
import { UnifiedLog } from './unified-log'

// What a person says while Claude Code works is an attachment row of its journal.
// The rows are those of Claude Code 2.1.354 with a picture pasted into its console.

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

let home = ''
beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-mid-turn-'))
  holder.dataDir = path.join(home, 'data')
  vi.stubEnv('HOME', home)
  vi.stubEnv('USERPROFILE', home)
})
afterEach(() => {
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  vi.unstubAllEnvs()
  fs.rmSync(home, { recursive: true, force: true })
})

const SESSION = '76789c40-a857-4d52-8a58-68fa9cfda396'
const SAID = '7fe332de-d280-4fb5-a799-24ea1eabdd83'
const SENT = '2d9b8e75-1c29-4a2e-8fe3-f54407f3fe54'
const words = '[Image #1] what is in it'
const image = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'iVBORw0KGgo=' } }
const withImage = [{ type: 'text', text: words }, image]
const row = (type: string, uuid: string, extra: object) =>
  ({ type, uuid, sessionId: SESSION, timestamp: '2026-12-25T17:41:45.136Z', ...extra }) as unknown as JsonlEntry
const message = (role: string, content: unknown) => ({ message: { role, content } })
const queued = (uuid: string, prompt: unknown, extra: object = { origin: { kind: 'human' } }) =>
  row('attachment', uuid, {
    attachment: { type: 'queued_command', commandMode: 'prompt', source_uuid: SENT, prompt, ...extra },
  })

/** A turn that read a file and was told something meanwhile. */
const journal = (prompt: unknown): JsonlEntry[] => [
  row('user', '34c3aa47-f085-485e-8e05-95e408ead0b0', message('user', 'first question')),
  row('assistant', '3870cdb8-11af-4cf8-8b2b-23d7096ee0ae', {
    message: {
      role: 'assistant',
      id: 'msg_1',
      content: [{ type: 'tool_use', id: 'toolu_0', name: 'mcp__user-tools__Read', input: { file_path: '/w/a.txt' } }],
    },
  }),
  row(
    'user',
    '1c0e677d-4171-43fc-acfc-9312042957f4',
    message('user', [{ type: 'tool_result', tool_use_id: 'toolu_0', content: 'text' }]),
  ),
  queued(SAID, prompt),
  row('assistant', 'd36c1ad7-ca0d-4200-9265-837d03c0ad58', {
    message: { role: 'assistant', id: 'msg_2', content: [{ type: 'text', text: 'done' }] },
  }),
]
const items = (entries: JsonlEntry[]): LogItem[] =>
  entries.map((entry, i) => ({ entry, offset: i * 10, end: i * 10 + 10 }))
const source: HandoffSource = { conversationId: 'c', engine: 'claude', model: null, target: 'codex' }
const given = (entries: JsonlEntry[]) => prepareDelivery(null, items(entries), source, undefined).items

it.each(['codex', 'antigravity', 'claude'] as const)(
  'gives %s what was said to a running turn, where it was read',
  (engine) => {
    for (const [prompt, content] of [
      ['plain words', 'plain words'],
      [withImage, withImage],
    ]) {
      const turns = portableTurns(given(journal(prompt)), engine)
      expect(turns.map((turn) => turn.role)).toEqual(['user', 'assistant', 'user', 'user', 'assistant'])
      expect(turns[3]).toMatchObject({ key: SAID, role: 'user', content })
    }
  },
)

it('writes the words and the picture in the form of each engine', () => {
  const rows = given(journal(withImage))
  expect(codexItems(rows)).toContainEqual({
    type: 'message',
    role: 'user',
    content: [
      { type: 'input_text', text: words },
      { type: 'input_image', image_url: 'data:image/png;base64,iVBORw0KGgo=' },
    ],
  })
  const step = steps(rows).find(({ key }) => key === SAID)!
  expect(step.type).toBe(14)
  expect(step.body.includes(words)).toBe(true)
  expect(step.body.includes(Buffer.from(image.source.data, 'base64'))).toBe(true)
  const records = claudeRecords(rows, { sessionId: 'new', cwd: '/w', model: 'claude-sonnet-5-6', parent: null })
  expect(records.find(({ uuid }) => uuid === SAID)?.message?.content).toEqual(withImage)
})

it('never makes a turn of the person from what Bridge, an agent or a task said', () => {
  const service = [
    queued('a', '<agent-message from="reviewer">\nDone\n</agent-message>', { isMeta: true, origin: { kind: 'peer' } }),
    queued('b', 'From a channel', { origin: { kind: 'channel' } }),
    queued('c', '<task-notification>\n<task-id>1</task-id>\n</task-notification>', {
      commandMode: 'task-notification',
    }),
    queued('d', 'A reminder', { isMeta: true }),
    row('attachment', 'e', { attachment: { type: 'task_reminder', content: [] } }),
  ]
  expect(hasTurns(items(service))).toBe(false)
  expect(portableTurns(given(service), 'codex')).toEqual([])
  expect(hasTurns(items([queued(SAID, 'plain words')]))).toBe(true)
})

it('gives a message once when the stopped turn left it and it was sent again', () => {
  const again = row('user', SENT, message('user', 'plain words'))
  const turns = portableTurns(given([...journal('plain words'), again]), 'codex')
  expect(turns.filter(({ content }) => content === 'plain words').map(({ key }) => key)).toEqual([SENT])
})

it('counts it, and keeps it in the text a new session gets instead of a native history', async () => {
  const estimate = (content: unknown) => JSON.stringify(content ?? '').length
  const budget = { tokens: 1, capacity: 40, estimate }
  const cut = prepareDelivery(null, items(journal('x'.repeat(60))), source, budget)
  expect(cut.items.map(({ entry }) => entry.uuid)).not.toContain(SAID)
  expect(cut.earlier).toContain('5 earlier messages')

  expect(buildHandoff(journal(withImage), source)?.text).toContain(words)
  const file = path.join(home, 'log.jsonl')
  fs.writeFileSync(
    file,
    journal(withImage)
      .map((entry) => JSON.stringify(entry) + '\n')
      .join(''),
  )
  expect((await digestOf(file))?.requests.map(({ text }) => text)).toEqual(['first question', words])
})

it('goes to the other engine and does not come back to Claude a second time', async () => {
  const sessionsDir = path.join(home, 'sessions')
  const settingsDir = path.join(sessionsDir, 'initial')
  const from = { engine: 'claude' as const, nativeId: SESSION, settingsDir, model: null }
  const claudeFile = nativeTranscriptPath(from)!
  fs.mkdirSync(path.dirname(claudeFile), { recursive: true })
  fs.writeFileSync(
    claudeFile,
    journal(withImage)
      .map((entry) => JSON.stringify(entry) + '\n')
      .join(''),
  )
  // Holds what a session of another engine is given; not its format.
  const received: string[] = []
  const other: ConversationContinuation = {
    openWrite: 'restart',
    async sync() {
      return { kind: 'delivered' }
    },
    async seed(target, rows) {
      received.push(...portableTurns(rows, 'codex').map(({ key }) => key))
      const nativeId = randomUUID()
      const file = nativeTranscriptPath({ ...target, nativeId })!
      fs.mkdirSync(path.dirname(file), { recursive: true })
      fs.writeFileSync(file, '')
      return { kind: 'seeded', nativeId }
    },
  }
  const there = (await planSwitch({
    manifest: null,
    sessionsDir,
    from,
    target: { engine: 'codex', model: null },
    driver: { continuation: other },
  }))!
  const manifest = commitSwitch(there)
  expect(received.filter((key) => key === SAID)).toHaveLength(1)

  const codex = activeSegment(manifest)
  const answer = {
    ...row('user', randomUUID(), message('user', 'asked in ChatGPT')),
    engine: 'codex',
    sessionId: codex.nativeId,
  }
  fs.appendFileSync(nativeTranscriptPath({ ...codex, nativeId: codex.nativeId! })!, JSON.stringify(answer) + '\n')
  startSegmentPump(manifest)!.stop()
  await planSwitch({
    manifest,
    sessionsDir,
    from: { engine: 'codex', nativeId: codex.nativeId!, settingsDir: codex.settingsDir, model: null },
    target: { engine: 'claude', model: null },
    driver: { continuation: claudeContinuation, prepareSegmentResume: async () => true },
  })
  const native = readLogEntries(claudeFile).map(({ entry }) => entry)
  expect(native.filter((entry) => JSON.stringify(entry).includes(words)).map(({ uuid }) => uuid)).toEqual([SAID])
  expect(native.some((entry) => JSON.stringify(entry).includes('asked in ChatGPT'))).toBe(true)
  const log = readLogEntries(unifiedLogPath(manifest)).map(({ entry }) => entry)
  expect(log.filter((entry) => JSON.stringify(entry).includes(words))).toHaveLength(1)
})
