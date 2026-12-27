// One dialogue at the unified-log boundary. Reopen each native store, replay
// the same byte range as after a lost acknowledgement, and read it again.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import Database from 'better-sqlite3'
import { expect, it, vi } from 'vitest'
import { CodexHost } from '../../src/core/codex/codex-host'
import { FakeCodexProcess } from '../../src/core/codex/fixtures/fake-process'
import { readLogEntries } from '../../src/core/conversation/log-read'
import { nativeTranscriptPath } from '../../src/core/conversation/native-paths'
import { antigravityDatabase } from '../../src/core/pty/antigravity-database'
import { antigravityContinuation } from '../../src/core/pty/antigravity-journal'
import { protobufFields } from '../../src/core/pty/antigravity-protobuf'
import { claudeContinuation } from '../../src/core/pty/claude-journal'
import { codexContinuation, type CodexItem } from '../../src/core/pty/codex-continuation'
import { engines, type Engine, type Snapshot } from './model'
import type { EngineDecisionTable } from './field-decisions'
import {
  auditAntigravityWrittenDb,
  auditClaudeWrittenRecords,
  auditCodexWrittenItems,
} from './writer-audit.test-support'

const runtime = vi.hoisted(() => ({ host: null as CodexHost | null }))
vi.mock('../../src/core/codex/codex-runtime', () => ({ codexRuntime: () => ({ host: async () => runtime.host }) }))

const snapshot: Snapshot = JSON.parse(fs.readFileSync(new URL('./data/managed-cli.json', import.meta.url), 'utf8'))
const tool = { claude: 'mcp__user-tools__Read', codex: 'mcp__bridge__Read', antigravity: 'mcp_bridge_Read' }
const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const input = { file_path: '/work/example.txt' }
const call = 'read_one'
const author = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Antigravity' }
const pairs = engines.flatMap((from) => engines.filter((to) => to !== from).map((to) => ({ from, to })))

function dialogue(from: Engine) {
  const row = (role: string, content: unknown) => ({ type: role, message: { role, content } })
  // Only the unified log keeps private reasoning. A boundary followed by a
  // summary becomes a single attributed note, never a second prompt.
  return (
    [
      row('user', [
        { type: 'text', text: 'question-one' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
      ]),
      row('assistant', [
        { type: 'thinking', thinking: 'source-private' },
        { type: 'text', text: 'checking-one' },
        { type: 'tool_use', id: call, name: tool[from], input },
      ]),
      row('user', [{ type: 'tool_result', tool_use_id: call, content: 'result-one' }]),
      row('assistant', 'answer-one'),
      { type: 'system', subtype: 'compact_boundary' },
      { ...row('user', 'summary-one'), isCompactSummary: true },
      row('user', 'question-two'),
      row('assistant', 'answer-two'),
    ]
      .map((entry, i) =>
        JSON.stringify({
          ...entry,
          engine: from,
          uuid: `row-${i}`,
          parentUuid: i ? `row-${i - 1}` : null,
          timestamp: new Date(Date.UTC(2026, 0, 1, 0, 0, i)).toISOString(),
        }),
      )
      .join('\n') + '\n'
  )
}

function checkClaude(file: string, summary: string) {
  const rows = readLogEntries(file).map((item) => item.entry)
  expect(auditClaudeWrittenRecords(snapshot.engines.claude, rows)).toEqual([])
  expect(rows.map((row) => row.parentUuid)).toEqual([null, ...rows.slice(0, -1).map((row) => row.uuid)])
  expect(rows.map((row) => [row.type, row.message?.content])).toEqual([
    [
      'user',
      [
        { type: 'text', text: 'question-one' },
        { type: 'image', source: { type: 'base64', media_type: 'image/png', data: image } },
      ],
    ],
    [
      'assistant',
      [
        { type: 'text', text: 'checking-one' },
        { type: 'tool_use', id: call, name: tool.claude, input },
      ],
    ],
    ['user', [{ type: 'tool_result', tool_use_id: call, content: 'result-one' }]],
    ['assistant', [{ type: 'text', text: 'answer-one' }]],
    ['user', summary],
    ['user', 'question-two'],
    ['assistant', [{ type: 'text', text: 'answer-two' }]],
  ])
  expect(rows[4]?.isMeta).toBe(true)
}

function checkCodex(file: string, summary: string) {
  const items: CodexItem[] = fs
    .readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line).payload)
  expect(auditCodexWrittenItems(snapshot.engines.codex, items)).toEqual([])
  const assistant = (text: string) => ({ type: 'message', role: 'assistant', content: [{ type: 'output_text', text }] })
  const receipts = new Set<string>()
  const bodies = items.map(({ id, ...item }) => {
    if (!id || receipts.has(id)) throw new Error('Missing or duplicate rollout receipt')
    receipts.add(id)
    return item
  })
  expect(bodies).toEqual([
    {
      type: 'message',
      role: 'user',
      content: [
        { type: 'input_text', text: 'question-one' },
        { type: 'input_image', image_url: 'data:image/png;base64,' + image },
      ],
    },
    assistant('checking-one'),
    { type: 'function_call', namespace: 'mcp__bridge', name: 'Read', call_id: call, arguments: JSON.stringify(input) },
    { type: 'function_call_output', call_id: call, output: 'result-one' },
    assistant('answer-one'),
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: summary }] },
    { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'question-two' }] },
    assistant('answer-two'),
  ])
}

function checkAntigravity(file: string, table: EngineDecisionTable, summary: string) {
  expect(auditAntigravityWrittenDb(snapshot.engines.antigravity, file, table)).toEqual([])
  const db = new Database(file, { readonly: true })
  try {
    const rows = db.prepare('SELECT step_type, step_payload FROM steps ORDER BY idx').all() as {
      step_type: number
      step_payload: Buffer
    }[]
    expect(rows.map((row) => row.step_type)).toEqual([14, 15, 38, 15, 14, 14, 15])
    const field = (bytes: Buffer, n: number) => protobufFields(bytes).find((f) => f.field === n)!.value
    const bodies = rows.map(({ step_type, step_payload }) => {
      expect(step_payload.includes('source-private')).toBe(false)
      return field(step_payload, step_type === 14 ? 19 : step_type === 15 ? 20 : 47)
    })
    expect(bodies.map((body, i) => field(body, rows[i]!.step_type === 14 ? 2 : i === 2 ? 3 : 1).toString())).toEqual([
      'question-one',
      'checking-one',
      'result-one',
      'answer-one',
      summary,
      'question-two',
      'answer-two',
    ])
    const media = field(bodies[0]!, 9)
    expect(field(media, 1).toString()).toBe('image/png')
    expect(field(media, 2).toString('base64')).toBe(image)
    const request = field(bodies[1]!, 7)
    expect([1, 2, 3].map((n) => field(request, n).toString())).toEqual([call, tool.antigravity, JSON.stringify(input)])
    expect(field(bodies[2]!, 2)).toEqual(request)
  } finally {
    db.close()
  }
}

it.for(pairs)('$from → $to preserves one dialogue after reopening and redelivery', async ({ from, to }, t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'transfer-'))
  t.onTestFinished(() => {
    vi.unstubAllEnvs()
    fs.rmSync(dir, { recursive: true, force: true })
  })
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', dir)
  const ctx = { log: path.join(dir, 'conversation.jsonl'), conversationId: 'one' }
  const source = dialogue(from)
  const summary = `[Bridge system note: ${author[from]} compacted its context here at 2026-01-01T00:00:05.000Z. Its summary of the conversation before this point:]\nsummary-one`
  fs.writeFileSync(ctx.log, source)
  const target = { engine: to, settingsDir: dir, model: null }
  const table: EngineDecisionTable = JSON.parse(
    fs.readFileSync(new URL(`./data/decisions/${to}.json`, import.meta.url), 'utf8'),
  )
  const visible = {
    claude: ['sample::native-history::user', 'sample::native-history::assistant'],
    codex: ['Message', 'FunctionCall', 'FunctionCallOutput'].map(
      (k) => 'codex-rs/protocol/src/models.rs::ResponseItem::' + k,
    ),
    antigravity: ['UserInput', 'PlannerResponse', 'McpTool'].map((k) => 'exa.cortex_pb.CortexStep' + k),
  }
  for (const name of visible[to]) expect(table.definitions[name]?.action, name).toBe('show')
  if (to === 'codex') {
    const file = path.join(dir, 'rollout.jsonl')
    // A fresh app-server connection for each delivery. Only the rollout survives.
    for (let pass = 0; pass < 2; pass++) {
      const proc = new FakeCodexProcess({
        'thread/read': () => ({ thread: { path: file } }),
        'thread/inject_items': ({ items }) => {
          for (const payload of items)
            fs.appendFileSync(file, JSON.stringify({ type: 'response_item', payload }) + '\n')
          return {}
        },
      })
      const host = (runtime.host = new CodexHost(proc))
      const detach = host.attach('one', { onNotification() {}, onGap() {}, onExit() {} })
      try {
        const result = await codexContinuation.syncOpen!({ ...target, nativeId: 'one' }, readLogEntries(ctx.log), ctx)
        expect(result.kind).toBe('delivered')
        expect(proc.requests('thread/inject_items')).toHaveLength(pass === 0 ? 1 : 0)
        checkCodex(file, summary)
      } finally {
        detach()
        await proc.close()
        runtime.host = null
      }
    }
  } else {
    const driver = to === 'claude' ? claudeContinuation : antigravityContinuation
    const seeded = await driver.seed!(target, readLogEntries(ctx.log), ctx)
    if (seeded.kind !== 'seeded') throw new Error(JSON.stringify(seeded))
    const session = { ...target, nativeId: seeded.nativeId }
    try {
      const check = () =>
        to === 'claude'
          ? checkClaude(nativeTranscriptPath(session)!, summary)
          : checkAntigravity(antigravityDatabase(session.nativeId)!, table, summary)
      check()
      expect((await driver.sync!(session, readLogEntries(ctx.log), ctx)).kind).toBe('delivered')
      check()
    } finally {
      await driver.discard!(session)
    }
  }
  expect(fs.readFileSync(ctx.log, 'utf8')).toBe(source)
})
