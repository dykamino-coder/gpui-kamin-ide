// Same polyfill the entry point loads (the archive module pulls in the proxy).
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The Claude transcript Bridge writes for the other engines' turns: read back
// by the same parser path the Claude CLI's own transcript takes (the segment
// pump into a unified log), it is the same conversation; the resume repair
// keeps every record; a switch to Claude resumes it natively.

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { commitSwitch } from '../conversation/switch-commit'
import { discardSeeded } from '../conversation/switch-seed'
import { planSwitch } from '../conversation/switch-plan'
import { slugDirOf } from '../conversation/native-paths'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { activeSegment, resetManifestCacheForTests, saveManifest } from '../conversation/manifest'
import { noteRetiring, resetConversationSyncForTests, syncConversation } from './conversation-sync'
import { SegmentPump } from '../conversation/segment-pump'
import { UnifiedLog } from '../conversation/unified-log'
import { readLogEntries, type LogItem } from '../conversation/log-read'
import { repairJsonlTail } from './jsonl-repair'
import { claudeContinuation, claudeRecords, recordUuid, toolUseId } from './claude-journal'
import { codexContinuation } from './codex-continuation'
import { readJournalCursor } from './claude-journal-cursor'
import { withContextBlock } from '../engine/context-block'
import { lastModelEntryForResume, repairTranscriptForResume } from './session-resume-helpers'

let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-journal-'))
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})

afterEach(() => {
  vi.restoreAllMocks()
  resetConversationSyncForTests()
  resetManifestCacheForTests()
  UnifiedLog.resetForTests()
  for (const k of ['HOME', 'USERPROFILE'] as const) {
    if (envBefore[k] === undefined) delete process.env[k]
    else process.env[k] = envBefore[k]
  }
  fs.rmSync(home, { recursive: true, force: true })
})

const U1 = '0b1c2d3e-0000-4000-8000-000000000001'
const at = (i: number) => `2026-12-01T10:00:${String(i).padStart(2, '0')}.000Z`
const entry = (uuid: string, type: 'user' | 'assistant', content: string | ContentBlock[], extra = {}) =>
  ({ type, uuid, parentUuid: null, timestamp: at(0), message: { role: type, content }, ...extra }) as JsonlEntry

/** A conversation as the unified log holds it after ChatGPT and Gemini turns. */
function conversation(): LogItem[] {
  const codex = { engine: 'codex' }
  const entries: JsonlEntry[] = [
    entry(
      U1,
      'user',
      withContextBlock('Read the notes.', '<bridge-context>\nhidden history\n</bridge-context>'),
      codex,
    ),
    entry('r1', 'assistant', [{ type: 'thinking', thinking: 'GPT reasoning, unsigned for Claude' }], codex),
    entry(
      'call_1:tool_use',
      'assistant',
      [{ type: 'tool_use', id: 'call_1', name: 'mcp__bridge__Read', input: { file_path: '/w/notes.md' } }],
      codex,
    ),
    entry(
      'call_1:tool_result',
      'user',
      [{ type: 'tool_result', tool_use_id: 'call_1', content: [{ type: 'text', text: 'notes body, in full' }] }],
      codex,
    ),
    entry('a1', 'assistant', 'The notes say FALCON.', codex),
    { type: 'system', uuid: 's1', subtype: 'engine_switch', content: '→ Gemini' } as unknown as JsonlEntry,
    entry(
      'g1',
      'assistant',
      [{ type: 'tool_use', id: 'step:4', name: 'view_file', input: { AbsolutePath: '/w/a.txt' } }],
      { engine: 'antigravity' },
    ),
    entry('g2', 'user', [{ type: 'tool_result', tool_use_id: 'step:4', content: 'alpha' }], { engine: 'antigravity' }),
    entry('g3', 'assistant', [{ type: 'tool_use', id: 'step:9', name: 'mcp_bridge_Bash', input: { command: 'ls' } }], {
      engine: 'antigravity',
    }),
  ]
  // The last call has no result: the switch cut its turn.
  let offset = 0
  return entries.map((e) => {
    const len = JSON.stringify(e).length + 1
    const item = { entry: e, offset, end: offset + len }
    offset += len
    return item
  })
}

/** What a conversation says, in the parser's terms: role and blocks, tool
 *  names without their MCP prefix (the viewer strips it too). */
function said(entries: readonly JsonlEntry[]) {
  const name = (n: string) => n.replace(/^mcp_{1,2}[^_]+(?:-[^_]+)*_{1,2}/, '')
  return entries
    .filter((e) => e.type === 'user' || e.type === 'assistant')
    .map((e) => {
      const c = e.message!.content!
      const blocks = typeof c === 'string' ? [{ type: 'text', text: c } as ContentBlock] : c
      return {
        uuid: e.uuid,
        type: e.type,
        blocks: blocks.map((b) =>
          b.type === 'tool_use'
            ? { use: name(b.name), id: b.id, input: b.input }
            : b.type === 'tool_result'
              ? { result: b.tool_use_id, content: b.content }
              : b.type === 'text'
                ? { text: b.text }
                : { other: b.type },
        ),
      }
    })
}

/** Records of a real Claude CLI 2.1.321 transcript: their keys and block
 *  shapes as the CLI wrote them, the values replaced (fixtures/). */
function fixtureLines(): string[] {
  return fs
    .readFileSync(path.join(__dirname, 'fixtures', 'claude-cli-lines.jsonl'), 'utf8')
    .trim()
    .split('\n')
}

/** Modules `from` loads at import time (static, non-type imports), transitively. */
function staticImports(from: string): Set<string> {
  const seen = new Set<string>()
  const visit = (file: string) => {
    if (seen.has(file)) return
    seen.add(file)
    const source = fs.readFileSync(file, 'utf8')
    for (const m of source.matchAll(/^(?:import|export)\s+(type\s+)?[^'"`]*?\bfrom\s+'(\.[^']+)'/gm)) {
      if (m[1]) continue
      const base = path.resolve(path.dirname(file), m[2]!)
      const next = [`${base}.ts`, path.join(base, 'index.ts')].find((f) => fs.existsSync(f))
      if (next) visit(next)
    }
  }
  visit(from)
  return seen
}

describe('Claude transcript of the other engines turns', () => {
  it('loads without the session code that loads the drivers (no import cycle back to it)', () => {
    const reached = [...staticImports(path.join(__dirname, 'claude-journal.ts'))].map((f) => path.basename(f))
    expect(reached).not.toContain('claude-launch.ts')
    expect(reached).not.toContain('engine-drivers.ts')
  })

  it('round trip: written for Claude, parsed back, it is the same conversation', async () => {
    const settingsDir = path.join(home, 'segment')
    const outcome = await claudeContinuation.seed!(
      { engine: 'claude', settingsDir, model: 'claude-sonnet-5-5' },
      conversation(),
      { conversationId: 'c', log: '' },
    )
    expect(outcome.kind).toBe('seeded')
    // Parsed the way a Claude CLI transcript is: the pump into a unified log.
    const log = path.join(home, 'unified.jsonl')
    new SegmentPump({
      dir: slugDirOf(settingsDir),
      log: UnifiedLog.of(log),
      from: { file: null, pos: 0 },
      since: 0,
    }).flush()
    const back = readLogEntries(log).map((i) => i.entry)
    expect(said(back)).toEqual([
      { uuid: U1, type: 'user', blocks: [{ text: 'Read the notes.' }] },
      {
        uuid: recordUuid('call_1:tool_use'),
        type: 'assistant',
        blocks: [{ use: 'Read', id: 'call_1', input: { file_path: '/w/notes.md' } }],
      },
      {
        uuid: recordUuid('call_1:tool_result'),
        type: 'user',
        blocks: [{ result: 'call_1', content: [{ type: 'text', text: 'notes body, in full' }] }],
      },
      { uuid: recordUuid('a1'), type: 'assistant', blocks: [{ text: 'The notes say FALCON.' }] },
      {
        uuid: recordUuid('s1'),
        type: 'user',
        blocks: [
          {
            text: '[Bridge system note: Model switched from ChatGPT to Gemini. Earlier assistant messages were written by the previously active engine/model — do not attribute them to yourself.]',
          },
        ],
      },
      // A tool Claude does not have: told as text, call and result.
      { uuid: recordUuid('g1'), type: 'assistant', blocks: [{ text: '[tool view_file] {"AbsolutePath":"/w/a.txt"}' }] },
      { uuid: recordUuid('g2'), type: 'assistant', blocks: [{ text: '[view_file result] alpha' }] },
      {
        uuid: recordUuid('g3'),
        type: 'assistant',
        blocks: [{ text: '[tool mcp_bridge_Bash interrupted; result unavailable] {"command":"ls"}' }],
      },
    ])
    // The gateway call remains native; the interrupted call remains visible as text.
    expect(back.some((e) => JSON.stringify(e).includes('mcp__user-tools__Read'))).toBe(true)
    expect(back.some((e) => JSON.stringify(e).includes('[tool mcp_bridge_Bash interrupted; result unavailable]'))).toBe(
      true,
    )
    expect(back.some((e) => JSON.stringify(e).includes('GPT reasoning'))).toBe(false)
    // One parent chain, as the CLI walks it.
    back.forEach((e, i) => expect(e.parentUuid).toBe(i === 0 ? null : back[i - 1]!.uuid))
  })

  it('appends to the CLI transcript after its last entry, and the resume repair keeps every record', async () => {
    const settingsDir = path.join(home, 'segment')
    const id = '11111111-2222-4333-8444-555555555555'
    const file = path.join(slugDirOf(settingsDir), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    const own = [
      {
        type: 'user',
        uuid: 'c-u1',
        parentUuid: null,
        sessionId: id,
        cwd: '/cli/cwd',
        version: '2.1.328',
        message: { role: 'user', content: 'hi' },
      },
      {
        type: 'assistant',
        uuid: 'c-a1',
        parentUuid: 'c-u1',
        sessionId: id,
        version: '2.1.328',
        message: {
          id: 'msg_01real',
          role: 'assistant',
          model: 'claude-opus-5-5',
          content: [{ type: 'text', text: 'hello' }],
          stop_reason: 'end_turn',
        },
      },
    ]
    fs.writeFileSync(file, own.map((e) => JSON.stringify(e)).join('\n') + '\n')
    const outcome = await claudeContinuation.sync!(
      { engine: 'claude', nativeId: id, settingsDir, model: 'claude-opus-5-5' },
      conversation(),
      { conversationId: 'c', log: '' },
    )
    expect(outcome).toEqual({ kind: 'delivered' })
    const lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l))
    expect(lines[2]).toMatchObject({ parentUuid: 'c-a1', sessionId: id, cwd: '/cli/cwd', version: '2.1.328' })
    const before = fs.readFileSync(file, 'utf8')
    expect((await repairTranscriptForResume(settingsDir, id)).repaired).toBe(false)
    expect(fs.readFileSync(file, 'utf8')).toBe(before)
    // A resume keeps the chat's Claude model, not another engine's.
    expect(lastModelEntryForResume(settingsDir, id)?.model).toBe('claude-opus-5-5')
  })

  it('names records and tool calls the way the CLI and the API take them', () => {
    expect(recordUuid(U1)).toBe(U1)
    expect(recordUuid('call_1:tool_use')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/)
    expect(recordUuid('call_1:tool_use')).toBe(recordUuid('call_1:tool_use'))
    expect(toolUseId('call_1')).toBe('call_1')
    expect(toolUseId('step:4')).toMatch(/^toolu_bridge_[0-9a-f]{24}$/)
    const records = claudeRecords(conversation(), { sessionId: 's', cwd: '/c', model: 'claude-x', parent: null })
    const assistants = records.filter((r) => r.type === 'assistant')
    for (const r of assistants)
      expect(r.message).toMatchObject({
        id: expect.stringMatching(/^msg_/),
        // As the API ends a turn: on a tool call `tool_use`, else `end_turn`.
        stop_reason: (r.message!.content as Array<{ type: string }>).some((b) => b.type === 'tool_use')
          ? 'tool_use'
          : 'end_turn',
        model: 'claude-x',
      })
    expect(new Set(assistants.map((r) => (r.message as { stop_reason?: string }).stop_reason))).toEqual(
      new Set(['tool_use', 'end_turn']),
    )
  })

  it('a write repeated after a crash adds nothing twice and keeps one chain without cycles', async () => {
    const settingsDir = path.join(home, 'segment')
    const id = '11111111-2222-4333-8444-555555555555'
    const file = path.join(slugDirOf(settingsDir), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, fixtureLines().join('\n') + '\n')
    const target = { engine: 'claude' as const, nativeId: id, settingsDir, model: 'claude-opus-5-5' }
    await claudeContinuation.sync!(target, conversation(), { conversationId: 'c', log: '' })
    // The crash: the position was not saved, and the last write was cut mid-line.
    const whole = fs.readFileSync(file, 'utf8')
    fs.writeFileSync(file, whole.slice(0, whole.length - 40))
    await claudeContinuation.sync!(target, conversation(), { conversationId: 'c', log: '' })
    await claudeContinuation.sync!(target, conversation(), { conversationId: 'c', log: '' })
    const lines = fs
      .readFileSync(file, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as JsonlEntry)
    const uuids = lines.map((l) => l.uuid)
    expect(new Set(uuids).size).toBe(uuids.length)
    expect(lines).toHaveLength(fixtureLines().length + 8)
    // One chain from the newest record back to the first, each parent before it.
    lines.forEach((l, i) => expect(l.parentUuid).toBe(i === 0 ? null : lines[i - 1]!.uuid))
  })

  it('gives every record of one log entry its own uuid', () => {
    const two = [
      entry('g1', 'assistant', [
        { type: 'tool_use', id: 'step:1', name: 'view_file', input: {} },
        { type: 'tool_use', id: 'step:2', name: 'list_dir', input: {} },
      ]),
      entry('g2', 'user', [
        { type: 'tool_result', tool_use_id: 'step:1', content: 'one' },
        { type: 'tool_result', tool_use_id: 'step:2', content: 'two' },
      ]),
    ].map((e, i) => ({ entry: { ...e, engine: 'antigravity' } as JsonlEntry, offset: i, end: i + 1 }))
    const records = claudeRecords(two, { sessionId: 's', cwd: '/c', model: 'claude-x', parent: null })
    const uuids = records.map((r) => r.uuid)
    expect(records).toHaveLength(3)
    expect(new Set(uuids).size).toBe(3)
    for (const r of records) expect(r.parentUuid).not.toBe(r.uuid)
  })

  it('delivers generated images to Claude as hidden context, including on legacy resume', async () => {
    const photo: ContentBlock = { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'YWJj' } }
    const source = [
      entry('photo', 'assistant', [photo]),
      entry('mixed', 'assistant', [{ type: 'text', text: 'caption' }, photo]),
    ].map((e, i) => ({ entry: { ...e, engine: 'codex' }, offset: i, end: i + 1 }))
    const ctx = { sessionId: 's', cwd: '/c', model: 'claude-x', parent: null }
    const rows = claudeRecords(source, ctx)
    expect(rows.map((row) => row.type)).toEqual(['user', 'user', 'assistant'])
    for (const row of rows.slice(0, 2)) {
      expect(row.isMeta).toBe(true)
      expect(row.message?.content).toContainEqual(photo)
    }
    expect(rows[0]?.uuid).toBe(recordUuid('photo'))
    expect(rows[2]?.message?.content).toEqual([{ type: 'text', text: 'caption' }])
    expect(rows[2]?.parentUuid).toBe(rows[1]?.uuid)
    expect(rows[2]?.uuid).toBe(recordUuid('mixed'))
    expect(claudeRecords(source, ctx)).toEqual(rows)
    expect(source[0]?.entry.type).toBe('assistant')

    const file = path.join(home, 'old.jsonl')
    const old = { ...rows[2], parentUuid: null, message: { ...rows[2]!.message, content: [photo] } }
    fs.writeFileSync(file, JSON.stringify(old) + '\n')
    expect((await repairJsonlTail(file)).repaired).toBe(true)
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ uuid: old.uuid, type: 'user', isMeta: true })
    expect((await repairJsonlTail(file)).repaired).toBe(false)
  })

  it('writes images the way the CLI writes them: a base64 source with its media type', () => {
    const image = [
      entry('call_2:tool_use', 'assistant', [{ type: 'tool_use', id: 'call_2', name: 'mcp__bridge__Shot', input: {} }]),
      entry('call_2:tool_result', 'user', [
        {
          type: 'tool_result',
          tool_use_id: 'call_2',
          content: [
            { type: 'text', text: 'shot' },
            { type: 'image', source: { type: 'url', url: 'data:image/jpeg;base64,/9j/4AAQ' } } as never,
            { type: 'image', source: { type: 'url', url: 'https://example.invalid/a.png' } } as never,
          ],
        },
      ]),
    ].map((e, i) => ({ entry: { ...e, engine: 'codex' } as JsonlEntry, offset: i, end: i + 1 }))
    const [, result] = claudeRecords(image, { sessionId: 's', cwd: '/c', model: 'claude-x', parent: null })
    const real = (fixtureLines().map((l) => JSON.parse(l)) as JsonlEntry[]).find(
      (l) => Array.isArray(l.message?.content) && l.message.content.some((b) => b.type === 'tool_result'),
    )!
    const realResult = (real.message!.content as ContentBlock[])[0] as { content: unknown[] }
    const written = ((result!.message!.content as ContentBlock[])[0] as { content: unknown[] }).content
    expect(written[1]).toEqual(realResult.content[1])
    expect(written[2]).toEqual({ type: 'text', text: '[image: https://example.invalid/a.png]' })
  })

  it('writes records with the keys of real CLI records: none invented, the missing ones bound to a live request', () => {
    const real = fixtureLines().map((l) => JSON.parse(l) as Record<string, any>)
    const settingsDir = path.join(home, 'segment')
    const records = claudeRecords(conversation(), {
      sessionId: 's',
      cwd: settingsDir,
      version: '2.1.321',
      gitBranch: 'main',
      entrypoint: 'cli',
      model: 'claude-x',
      parent: null,
    }) as Array<Record<string, any>>
    const keys = (o: Record<string, unknown> | undefined) => new Set(Object.keys(o ?? {}))
    const union = (rows: Array<Record<string, any>>, pick: (r: Record<string, any>) => Record<string, unknown>) =>
      new Set(rows.flatMap((r) => [...keys(pick(r))]))
    // Fields the CLI writes from the live request or prompt that made the record.
    const REQUEST_BOUND = {
      user: [
        'permissionMode',
        'origin',
        'promptSource',
        'turnOrigin',
        'turnPosition',
        'clientPlatform',
        'turnAttributionKey',
        'toolUseResult',
        'sourceToolAssistantUUID',
        'permissionDecision',
      ],
      assistant: [
        'serverClassifierRequest',
        'apiBlockIndex',
        'requestId',
        'requestRef',
        'requestedModel',
        'advisorModel',
        'effort',
        'perTurnEffort',
        'toolInputStreamMs',
        'wireToolInputs',
        'promptCacheRequested',
      ],
      message: ['container', 'stop_details', 'input_transformations', 'diagnostics', 'context_management'],
      usage: [
        'output_tokens_details',
        'server_tool_use',
        'service_tier',
        'cache_creation',
        'inference_geo',
        'iterations',
        'speed',
        'fallback_credit',
      ],
    }
    const CLI_META_KEYS: Record<'user' | 'assistant', readonly string[]> = {
      // Real Claude CLI writes `isMeta: true` on synthetic meta user rows;
      // the fixture holds only real user prompts.
      user: ['isMeta'],
      assistant: [],
    }
    for (const type of ['user', 'assistant'] as const) {
      const ours = records.filter((r) => r.type === type)
      const theirs = real.filter((r) => r.type === type)
      for (const [pick, bound, allowedExtra] of [
        [(r: Record<string, any>) => r, REQUEST_BOUND[type], CLI_META_KEYS[type]],
        ...(type === 'assistant'
          ? ([
              [(r: Record<string, any>) => r.message, REQUEST_BOUND.message, []],
              [(r: Record<string, any>) => r.message.usage, REQUEST_BOUND.usage, []],
            ] as const)
          : []),
      ] as Array<[(r: Record<string, any>) => Record<string, unknown>, string[], readonly string[]]>) {
        const mine = union(ours, pick)
        const cli = union(theirs, pick)
        expect([...mine].filter((k) => !cli.has(k) && !allowedExtra.includes(k))).toEqual([])
        expect([...cli].filter((k) => !mine.has(k)).sort()).toEqual([...bound].sort())
      }
    }
  })

  it('tells the CLI the honest size of the context: the real last usage plus what follows it', async () => {
    const settingsDir = path.join(home, 'segment')
    const id = '11111111-2222-4333-8444-555555555555'
    const file = path.join(slugDirOf(settingsDir), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, fixtureLines().join('\n') + '\n')
    const big = 'ж'.repeat(40_000)
    const items = [entry('b1', 'user', big), entry('b2', 'assistant', `ok ${big}`)].map((e, i) => ({
      entry: { ...e, engine: 'codex' } as JsonlEntry,
      offset: i,
      end: i + 1,
    }))
    await claudeContinuation.sync!({ engine: 'claude', nativeId: id, settingsDir, model: 'claude-opus-5-5' }, items, {
      conversationId: 'c',
      log: '',
    })
    const last = JSON.parse(fs.readFileSync(file, 'utf8').trim().split('\n').at(-1)!) as JsonlEntry
    const usage = last.message!.usage!
    // 5 + 300 + 16200 + 12 of the real answer, then the 10000-token user turn.
    expect(usage.input_tokens).toBe(16_517 + 10_000)
    expect(usage.output_tokens).toBe(Math.round(`ok ${big}`.length / 4))
  })

  it('keeps Claude own tool calls of an earlier session native, not told as text', () => {
    const own = [
      entry('o1', 'assistant', [{ type: 'tool_use', id: 'toolu_own', name: 'Read', input: { file_path: '/w' } }]),
      entry('o2', 'user', [{ type: 'tool_result', tool_use_id: 'toolu_own', content: 'body' }]),
    ].map((e, i) => ({ entry: e, offset: i, end: i + 1 }))
    const [call, result] = claudeRecords(own, { sessionId: 's', cwd: '/c', model: 'claude-x', parent: null })
    expect((call!.message!.content as ContentBlock[])[0]).toMatchObject({ type: 'tool_use', name: 'Read' })
    expect((result!.message!.content as ContentBlock[])[0]).toMatchObject({ type: 'tool_result' })
  })

  it('reads only newly appended transcript bytes after a checkpoint, including after restart', async () => {
    const settingsDir = path.join(home, 'segment')
    const target = { engine: 'claude' as const, nativeId: U1, settingsDir, model: null }
    const file = path.join(slugDirOf(settingsDir), `${U1}.jsonl`)
    fs.mkdirSync(path.dirname(file), { recursive: true })
    fs.writeFileSync(file, fixtureLines().join('\n') + '\n')
    const context = { conversationId: 'c', log: '' }
    await claudeContinuation.sync!(target, conversation(), context)
    let bytes = 0
    const nativeFds = new Set<number>()
    const open = fs.openSync.bind(fs)
    const read = fs.readSync.bind(fs)
    const asyncOpen = fs.promises.open.bind(fs.promises)
    const spies = [
      vi.spyOn(fs, 'openSync').mockImplementation(((p: fs.PathLike, ...args: unknown[]) => {
        const fd = Reflect.apply(open, fs, [p, ...args]) as number
        if (String(p) === file) nativeFds.add(fd)
        else nativeFds.delete(fd)
        return fd
      }) as typeof fs.openSync),
      vi.spyOn(fs, 'readSync').mockImplementation(((fd: number, ...args: unknown[]) => {
        const n = Reflect.apply(read, fs, [fd, ...args]) as number
        if (nativeFds.has(fd)) bytes += n
        return n
      }) as typeof fs.readSync),
      vi.spyOn(fs.promises, 'open').mockImplementation(async (...args) => {
        const fh = await asyncOpen(...args)
        if (String(args[0]) === file) {
          const original = fh.read.bind(fh)
          fh.read = (async (...a: unknown[]) => {
            const result = (await Reflect.apply(original, fh, a)) as { bytesRead: number; buffer: Buffer }
            bytes += result.bytesRead
            return result
          }) as typeof fh.read
        }
        return fh
      }),
    ]
    try {
      await claudeContinuation.sync!(target, conversation(), context)
      expect(bytes).toBe(0)
      const tail = JSON.stringify(entry('native-tail', 'user', 'новый ход', { sessionId: U1 })) + '\n'
      fs.appendFileSync(file, tail)
      await claudeContinuation.sync!(target, conversation(), context)
      expect(bytes).toBe(Buffer.byteLength(tail))
    } finally {
      for (const spy of spies) spy.mockRestore()
    }
  })

  it('recovers an append lost before checkpoint and repairs a torn UTF-8 tail', async () => {
    const file = path.join(home, 'native.jsonl')
    const first = JSON.stringify(entry('first', 'user', 'one')) + '\n'
    fs.writeFileSync(file, first)
    await readJournalCursor(file)
    const next = JSON.stringify(entry('second', 'assistant', 'два')) + '\n'
    fs.appendFileSync(file, Buffer.concat([Buffer.from(next), Buffer.from([0x7b, 0x22, 0xd0])]))
    const recovered = await readJournalCursor(file)
    expect(recovered.uuids).toEqual(['first', 'second'])
    expect(recovered.parent).toBe('second')
    expect(fs.readFileSync(file, 'utf8')).toBe(first + next)
    expect((await readJournalCursor(file)).uuids).toEqual(['first', 'second'])
    // Truncation and replacement invalidate the old native UUID index.
    fs.writeFileSync(file, first)
    expect((await readJournalCursor(file)).uuids).toEqual(['first'])
    fs.renameSync(file, `${file}.old`)
    fs.writeFileSync(file, next)
    expect((await readJournalCursor(file)).uuids).toEqual(['second'])
  })

  it('removes a written session no engine went on to run', async () => {
    const settingsDir = path.join(home, 'segment')
    const seeded = await claudeContinuation.seed!(
      { engine: 'claude', settingsDir, model: 'claude-x' },
      conversation(),
      { conversationId: 'c', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('not seeded')
    const file = path.join(slugDirOf(settingsDir), `${seeded.nativeId}.jsonl`)
    expect(fs.existsSync(file)).toBe(true)
    await claudeContinuation.discard!({ engine: 'claude', nativeId: seeded.nativeId, settingsDir, model: null })
    expect(fs.existsSync(file)).toBe(false)
  })

  it('the background never writes a transcript while its CLI runs or is still stopping', async () => {
    const { engineDriver } = await import('./engine-drivers')
    vi.spyOn(codexContinuation, 'sync').mockResolvedValue({ kind: 'fallback', reason: 'no_native_sync' })
    vi.spyOn(engineDriver('codex'), 'nativeCapacity').mockResolvedValue({
      windowTokens: null,
      requestInputLimitTokens: null,
      reserveTokens: 20_000,
      compact: 'unsupported',
      automaticCompaction: 'unproven',
      source: 'unavailable',
    })
    const sessionsDir = path.join(home, '.claude', 'bridge-sessions', 'tok')
    const settingsDir = path.join(sessionsDir, 'chat-1')
    const id = '11111111-2222-4333-8444-555555555555'
    const native = path.join(slugDirOf(settingsDir), `${id}.jsonl`)
    fs.mkdirSync(path.dirname(native), { recursive: true })
    fs.writeFileSync(native, fixtureLines().join('\n') + '\n')
    const plan = (await planSwitch({
      manifest: null,
      sessionsDir,
      from: { engine: 'claude', nativeId: id, settingsDir, model: 'claude-opus-5-5' },
      target: { engine: 'codex', model: null },
      driver: { continuation: codexContinuation },
    }))!
    const manifest = commitSwitch(plan)
    activeSegment(manifest).nativeId = 'thread-1'
    saveManifest(manifest)
    const log = UnifiedLog.of(unifiedLogPath(plan.ref))
    log.append([{ ...entry('k1', 'user', 'KINGFISHER from ChatGPT'), sessionId: 'thread-1', engine: 'codex' } as never])
    const before = fs.readFileSync(native, 'utf8')
    // The left Claude CLI is still stopping: nothing is written until it exits.
    let exited!: () => void
    noteRetiring(settingsDir, new Promise<void>((resolve) => (exited = resolve)))
    const background = syncConversation(plan.ref)
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(fs.readFileSync(native, 'utf8')).toBe(before)
    exited()
    await background
    expect(fs.readFileSync(native, 'utf8')).toContain('KINGFISHER from ChatGPT')
    // Claude runs the chat again: its transcript is the CLI's alone.
    manifest.active = 0
    saveManifest(manifest)
    log.append([{ ...entry('k2', 'user', 'HERON from ChatGPT'), sessionId: 'thread-1', engine: 'codex' } as never])
    const running = fs.readFileSync(native, 'utf8')
    await syncConversation(plan.ref)
    expect(fs.readFileSync(native, 'utf8')).toBe(running)
  })

  it('a switch to Claude from a chat it never ran in starts from the written transcript', async () => {
    const sessionsDir = path.join(home, '.claude', 'bridge-sessions', 'tok')
    const settingsDir = path.join(sessionsDir, 'chat-1')
    const native = path.join(slugDirOf(settingsDir), 'thread-1.jsonl')
    fs.mkdirSync(path.dirname(native), { recursive: true })
    fs.writeFileSync(
      native,
      conversation()
        .map((i) => JSON.stringify(i.entry))
        .join('\n') + '\n',
    )
    const plan = (await planSwitch({
      manifest: null,
      sessionsDir,
      from: { engine: 'codex', nativeId: 'thread-1', settingsDir, model: 'gpt-6' },
      target: { engine: 'claude', model: 'claude-sonnet-5-5' },
      driver: { continuation: claudeContinuation },
    }))!
    expect(plan.continuation).toEqual({ session: 'fresh', delivery: 'native' })
    expect(plan.segment.pendingContext).toBeNull()
    const file = path.join(slugDirOf(plan.segment.settingsDir), `${plan.segment.nativeId}.jsonl`)
    expect(fs.readFileSync(file, 'utf8')).toContain('The notes say FALCON.')
    expect(plan.segment.pump).toEqual({ file, pos: fs.statSync(file).size })
    // The start fails: the written session goes with the switch.
    await discardSeeded(plan, claudeContinuation)
    expect(fs.existsSync(file)).toBe(false)
  })
})
