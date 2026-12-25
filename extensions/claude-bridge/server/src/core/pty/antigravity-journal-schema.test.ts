import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import Database from 'better-sqlite3'
import { afterEach, expect, it, vi } from 'vitest'
import { antigravityContinuation } from './antigravity-journal'
import { antigravityDatabase } from './antigravity-database'
import { extractProtobuf, wire } from '../../../test-support/native-format-map/protobuf'
import { hash, type Capture, type Field, type Snapshot } from '../../../test-support/native-format-map/model'
import type { LogItem } from '../conversation/log-read'

// Exercise the serializer, not media availability/network policy.
vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

const pinned = (
  JSON.parse(
    fs.readFileSync(new URL('../../../test-support/native-format-map/data/managed-cli.json', import.meta.url), 'utf8'),
  ) as Snapshot
).engines.antigravity
const version = fs
  .readFileSync(new URL('../../../Dockerfile', import.meta.url), 'utf8')
  .match(/^ARG AGY_VERSION=(.+)$/m)![1]!
  .trim()
let home = ''
afterEach(() => {
  vi.unstubAllEnvs()
  if (home) fs.rmSync(home, { recursive: true, force: true })
})

type Raw = Array<{ number: number; value: number | string }>
function descriptor(field: Field): Raw {
  return JSON.parse(field.signature) as Raw
}
function deprecated(field: Field, enumeration = false): boolean {
  const options = descriptor(field).find((item) => item.number === (enumeration ? 3 : 8))
  return (
    !!options &&
    wire(Buffer.from(String(options.value), 'base64')).some(
      (item) => item.number === (enumeration ? 1 : 3) && item.value === 1,
    )
  )
}

function member(capture: Capture, id: string, number: number, label: string): void {
  const target = capture.definitions[id]
  if (!target || target.kind !== 'enum') throw new Error(`missing enum ${id}`)
  const value = Object.values(target.fields).find((candidate) => candidate.number === number)
  if (!value || deprecated(value, true)) throw new Error(`unknown/deprecated enum ${label}=${number}`)
}

// Walk every actual protobuf byte the writer emits, recursively. Unknown fields,
// deprecated fields/enum values and mismatched wire types are all failures.
function audit(capture: Capture, id: string, bytes: Buffer, seen = new Set<string>()): Set<string> {
  const definition = capture.definitions[id]
  if (!definition || definition.kind !== 'message') throw new Error(`missing message ${id}`)
  for (const item of wire(bytes)) {
    const match = Object.entries(definition.fields).find(([, field]) => field.number === item.number)
    if (!match) throw new Error(`unknown field ${id}.${item.number}`)
    const [name, field] = match
    const label = `${id}.${name}`
    if (deprecated(field)) throw new Error(`deprecated field ${label}`)
    seen.add(label)
    const type = descriptor(field).find((part) => part.number === 5)?.value
    const expectedWire = [9, 11, 12].includes(Number(type))
      ? 2
      : [1, 6, 16].includes(Number(type))
        ? 1
        : [2, 7, 15].includes(Number(type))
          ? 5
          : 0
    if (item.wire !== expectedWire) throw new Error(`wire type ${label}`)
    for (const ref of field.refs) {
      const target = capture.definitions[ref]
      if (!target) throw new Error(`missing type ${ref}`)
      if (target.kind === 'message') audit(capture, ref, item.value as Buffer, seen)
      else if (target.kind === 'enum') member(capture, ref, Number(item.value), label)
    }
  }
  return seen
}

it('requires a schema recapture whenever the managed Antigravity version changes', () => {
  expect(pinned.version).toBe(version)
})

it('rejects the former deprecated user field and unknown writer fields', () => {
  expect(() => audit(pinned, 'exa.cortex_pb.CortexStepUserInput', Buffer.from([10, 1, 120]))).toThrow('deprecated')
  expect(() => audit(pinned, 'exa.cortex_pb.CortexStepUserInput', Buffer.from([248, 127, 1]))).toThrow('unknown')
})

it('writes only current fields across text, tool calls/results, errors and all media encodings', async () => {
  const binary = process.env.AGY_SCHEMA_BINARY
  let capture = pinned
  if (binary) {
    const bytes = fs.readFileSync(binary)
    expect(execFileSync(binary, ['--version'], { encoding: 'utf8' })).toContain(version)
    expect(hash(bytes)).toBe(pinned.fingerprint)
    capture = extractProtobuf(bytes, version, hash(bytes))
  }
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-schema-'))
  vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', home)
  const images = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    { type: 'image', source: { type: 'url', url: 'data:image/png;base64,aGVsbG8=' } },
    { type: 'image', source: { type: 'url', url: 'https://example.test/image.png' } },
  ]
  const entries = [
    { role: 'user', content: [{ type: 'text', text: 'user text' }, ...images] },
    {
      role: 'assistant',
      content: [
        { type: 'text', text: 'assistant text' },
        ...images,
        { type: 'tool_use', id: 'ok', name: 'mcp__bridge__Read', input: { file_path: '/x.png' } },
        { type: 'tool_use', id: 'error', name: 'custom', input: {} },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'ok', content: [{ type: 'text', text: 'result' }, ...images] },
        { type: 'tool_result', tool_use_id: 'error', is_error: true, content: 'failed' },
      ],
    },
  ]
  const items = entries.map((message, i) => ({
    offset: i * 100,
    end: (i + 1) * 100,
    entry: { uuid: `schema-${i}`, timestamp: '2026-12-01T12:00:00.123Z', type: message.role, message },
  })) as LogItem[]
  const result = await antigravityContinuation.seed!({ engine: 'antigravity', model: null, settingsDir: home }, items, {
    conversationId: 'schema',
    log: '',
    cwd: home,
  })
  if (result.kind !== 'seeded') throw new Error('not seeded')
  const db = new Database(antigravityDatabase(result.nativeId)!)
  const seen = new Set<string>()
  try {
    const rows = db.prepare('SELECT step_type,status,metadata,step_payload FROM steps').all() as Array<{
      step_type: number
      status: number
      metadata: Buffer
      step_payload: Buffer
    }>
    expect(rows).toHaveLength(5)
    for (const row of rows) {
      audit(capture, 'gemini_coder.Step', row.step_payload, seen)
      audit(capture, 'exa.cortex_pb.CortexStepMetadata', row.metadata, seen)
      // The SQLite index columns are the CLI's copies of Step.type and Step.status.
      const envelope = wire(row.step_payload)
      expect(row.step_type).toBe(envelope.find((item) => item.number === 1)?.value)
      expect(row.status).toBe(envelope.find((item) => item.number === 4)?.value)
      member(capture, 'exa.cortex_pb.CortexStepType', row.step_type, 'steps.step_type')
      member(capture, 'exa.cortex_pb.CortexStepStatus', row.status, 'steps.status')
    }
    // trajectory_meta columns carry the CLI's trajectory enums.
    const meta = db.prepare('SELECT trajectory_type,source FROM trajectory_meta').all() as Array<{
      trajectory_type: number
      source: number
    }>
    expect(meta).toHaveLength(1)
    member(capture, 'exa.cortex_pb.CortexTrajectoryType', meta[0]!.trajectory_type, 'trajectory_meta.trajectory_type')
    member(capture, 'exa.cortex_pb.CortexTrajectorySource', meta[0]!.source, 'trajectory_meta.source')
    // trajectory_metadata_blob carries workspace URIs and created_at so agy
    // indexes the seeded conversation like a normal one.
    const metaBlob = db.prepare("SELECT data FROM trajectory_metadata_blob WHERE id = 'main'").get() as
      { data: Buffer } | undefined
    expect(metaBlob?.data.length).toBeGreaterThan(0)
    audit(capture, 'exa.cortex_pb.CortexTrajectoryMetadata', metaBlob!.data, seen)
  } finally {
    db.close()
  }
  // Ensure every serializer branch was exercised; a fixture silently dropping
  // media or tool results must not make the schema check vacuously green.
  expect([...seen].sort()).toEqual(
    [
      'gemini_coder.Step.type',
      'gemini_coder.Step.status',
      'gemini_coder.Step.metadata',
      'gemini_coder.Step.user_input',
      'gemini_coder.Step.planner_response',
      'gemini_coder.Step.mcp_tool',
      'exa.cortex_pb.CortexStepMetadata.created_at',
      'exa.cortex_pb.CortexStepMetadata.source',
      'exa.cortex_pb.CortexStepMetadata.execution_id',
      'google.protobuf.Timestamp.seconds',
      'google.protobuf.Timestamp.nanos',
      'exa.cortex_pb.CortexStepUserInput.user_response',
      'exa.cortex_pb.CortexStepUserInput.items',
      'exa.codeium_common_pb.TextOrScopeItem.text',
      'exa.cortex_pb.CortexStepUserInput.media',
      'exa.cortex_pb.CortexStepPlannerResponse.response',
      'exa.cortex_pb.CortexStepPlannerResponse.tool_calls',
      'exa.codeium_common_pb.ChatToolCall.id',
      'exa.codeium_common_pb.ChatToolCall.name',
      'exa.codeium_common_pb.ChatToolCall.arguments_json',
      'exa.cortex_pb.CortexStepMcpTool.server_name',
      'exa.cortex_pb.CortexStepMcpTool.tool_call',
      'exa.cortex_pb.CortexStepMcpTool.result_string',
      'exa.cortex_pb.CortexStepMcpTool.media',
      'exa.codeium_common_pb.Media.mime_type',
      'exa.codeium_common_pb.Media.inline_data',
      'exa.codeium_common_pb.Media.uri',
      'exa.cortex_pb.CortexTrajectoryMetadata.created_at',
      'exa.cortex_pb.CortexTrajectoryMetadata.workspace_uris',
    ].sort(),
  )
}, 60_000)
