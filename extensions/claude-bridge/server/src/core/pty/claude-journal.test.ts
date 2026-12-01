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

import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { planSwitch, slugDirOf } from '../conversation/conversation'
import { resetManifestCacheForTests } from '../conversation/manifest'
import { SegmentPump } from '../conversation/segment-pump'
import { UnifiedLog, readLogEntries, type LogItem } from '../conversation/unified-log'
import { claudeContinuation, claudeRecords, recordUuid, toolUseId } from './claude-journal'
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
    entry(U1, 'user', 'Read the notes.\n\n<bridge-context>\nhidden history\n</bridge-context>', codex),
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

describe('Claude transcript of the other engines turns', () => {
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
      // A tool Claude does not have: told as text, call and result.
      { uuid: recordUuid('g1'), type: 'assistant', blocks: [{ text: '[tool view_file] {"AbsolutePath":"/w/a.txt"}' }] },
      { uuid: recordUuid('g2'), type: 'assistant', blocks: [{ text: '[view_file result] alpha' }] },
    ])
    // The gateway call is the one Claude itself makes; the cut call is gone.
    expect(back.some((e) => JSON.stringify(e).includes('mcp__user-tools__Read'))).toBe(true)
    expect(back.some((e) => JSON.stringify(e).includes('Bash'))).toBe(false)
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
    for (const r of records.filter((r) => r.type === 'assistant'))
      expect(r.message).toMatchObject({
        id: expect.stringMatching(/^msg_/),
        stop_reason: 'end_turn',
        model: 'claude-x',
      })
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
  })
})
