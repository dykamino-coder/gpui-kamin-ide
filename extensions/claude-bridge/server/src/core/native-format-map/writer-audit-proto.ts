// Protobuf and SQLite wire-level writer auditor for Antigravity native
// journals (`conversations/<id>.db`), validating every emitted field, wire
// type, enum value and required envelope key against managed-cli.json.
import Database from 'better-sqlite3'
import { wire } from './protobuf.js'
import type { Capture, Field } from './model.js'

const AGY_NATIVE_TABLES = new Set([
  'trajectory_meta',
  'steps',
  'gen_metadata',
  'executor_metadata',
  'parent_references',
  'trajectory_metadata_blob',
  'battle_mode_infos',
])
// Documented Bridge idempotency/migration receipt tables co-located in SQLite.
const AGY_BRIDGE_RECEIPT_TABLES = new Set(['bridge_imports', 'bridge_import_migrations'])

const REQUIRED_INNER_FIELDS: Record<string, readonly string[]> = {
  'exa.cortex_pb.CortexStepUserInput': ['user_response'],
  'exa.cortex_pb.CortexStepMcpTool': ['server_name', 'tool_call', 'result_string'],
  'exa.codeium_common_pb.ChatToolCall': ['id', 'name', 'arguments_json'],
}

type ProtoRaw = Array<{ number: number; value: number | string }>

export function isProtoDeprecated(field: Field, isEnum = false): boolean {
  const opts = (JSON.parse(field.signature) as ProtoRaw).find((item) => item.number === (isEnum ? 3 : 8))
  return (
    !!opts &&
    wire(Buffer.from(String(opts.value), 'base64')).some((item) => item.number === (isEnum ? 1 : 3) && item.value === 1)
  )
}

export function checkProtoEnum(capture: Capture, id: string, num: number, label: string, problems: string[]): void {
  const def = capture.definitions[id]
  if (!def || def.kind !== 'enum') {
    problems.push(`${label}: missing enum ${id}`)
    return
  }
  const value = Object.values(def.fields).find((f) => f.number === num)
  if (!value || isProtoDeprecated(value, true)) problems.push(`${label}: unknown/deprecated enum ${id}=${num}`)
}

export function checkProtoMessage(
  capture: Capture,
  id: string,
  buf: Buffer,
  label: string,
  problems: string[],
): Set<string> {
  const seen = new Set<string>()
  const def = capture.definitions[id]
  if (!def || def.kind !== 'message') {
    problems.push(`${label}: missing message ${id}`)
    return seen
  }
  for (const item of wire(buf)) {
    const match = Object.entries(def.fields).find(([, f]) => f.number === item.number)
    if (!match) {
      problems.push(`${label}: unknown protobuf field ${id}.${item.number}`)
      continue
    }
    const [name, field] = match
    const fLabel = `${label}.${name}`
    seen.add(name)
    if (isProtoDeprecated(field)) problems.push(`${fLabel}: deprecated protobuf field ${id}.${name}`)
    const typeNum = Number((JSON.parse(field.signature) as ProtoRaw).find((p) => p.number === 5)?.value)
    const expectedWire = [9, 11, 12].includes(typeNum)
      ? 2
      : [1, 6, 16].includes(typeNum)
        ? 1
        : [2, 7, 15].includes(typeNum)
          ? 5
          : 0
    if (item.wire !== expectedWire) problems.push(`${fLabel}: wire type mismatch`)
    for (const ref of field.refs) {
      const target = capture.definitions[ref]
      if (!target) problems.push(`${fLabel}: missing ref ${ref}`)
      else if (target.kind === 'message') checkProtoMessage(capture, ref, item.value as Buffer, fLabel, problems)
      else if (target.kind === 'enum') checkProtoEnum(capture, ref, Number(item.value), fLabel, problems)
    }
  }
  for (const req of REQUIRED_INNER_FIELDS[id] ?? []) {
    if (!seen.has(req)) problems.push(`${label}: missing required field ${id}.${req}`)
  }
  return seen
}

export function auditAntigravityWrittenDb(capture: Capture, dbPath: string): string[] {
  const problems: string[] = []
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const tables = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>).map(
      (r) => r.name,
    )
    for (const t of tables) {
      if (!AGY_NATIVE_TABLES.has(t) && !AGY_BRIDGE_RECEIPT_TABLES.has(t))
        problems.push(`antigravity: unexpected SQLite table '${t}'`)
    }
    const rows = db.prepare('SELECT idx, step_type, status, metadata, step_payload FROM steps').all() as Array<{
      idx: number
      step_type: number
      status: number
      metadata: Buffer
      step_payload: Buffer
    }>
    if (!rows.length) problems.push('antigravity writer emitted no steps')
    const payloadMap: Record<number, string> = { 14: 'user_input', 15: 'planner_response', 38: 'mcp_tool' }
    for (const row of rows) {
      const label = `antigravity.step[${row.idx}]`
      const stepFields = checkProtoMessage(capture, 'gemini_coder.Step', row.step_payload, label, problems)
      for (const req of ['type', 'status', 'metadata'])
        if (!stepFields.has(req)) problems.push(`${label}: missing required Step.${req}`)
      const metaFields = checkProtoMessage(
        capture,
        'exa.cortex_pb.CortexStepMetadata',
        row.metadata,
        `${label}.metadata`,
        problems,
      )
      for (const req of ['created_at', 'source'])
        if (!metaFields.has(req)) problems.push(`${label}.metadata: missing required ${req}`)
      checkProtoEnum(capture, 'exa.cortex_pb.CortexStepType', row.step_type, `${label}.step_type`, problems)
      checkProtoEnum(capture, 'exa.cortex_pb.CortexStepStatus', row.status, `${label}.status`, problems)
      const expectedPayload = payloadMap[row.step_type]
      if (expectedPayload && !stepFields.has(expectedPayload))
        problems.push(`${label}: missing required Step.${expectedPayload} for step_type=${row.step_type}`)
    }
    const meta = db.prepare('SELECT trajectory_type, source FROM trajectory_meta').all() as Array<{
      trajectory_type: number
      source: number
    }>
    if (!meta.length) problems.push('antigravity: missing trajectory_meta row')
    for (const m of meta) {
      checkProtoEnum(capture, 'exa.cortex_pb.CortexTrajectoryType', m.trajectory_type, 'trajectory_meta.trajectory_type', problems)
      checkProtoEnum(capture, 'exa.cortex_pb.CortexTrajectorySource', m.source, 'trajectory_meta.source', problems)
    }
  } finally {
    db.close()
  }
  return problems
}
