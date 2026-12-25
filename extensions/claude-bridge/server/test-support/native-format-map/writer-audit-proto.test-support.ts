// Protobuf and SQLite wire-level writer auditor for Antigravity native
// journals (`conversations/<id>.db`), deriving native SQLite tables/columns,
// step-type → payload mappings, proto2 required fields and writer-required
// proto3 fields from managed-cli.json + verified decision tables.
import Database from 'better-sqlite3'
import { effectiveFieldDecision, type EngineDecisionTable } from './field-decisions.js'
import type { Capture, Field } from './model.js'
import { wire } from './protobuf.js'

/** What Bridge itself keeps in the same file: its receipts of imports and of their migrations. */
const BRIDGE_TABLES: ReadonlySet<string> = new Set(['bridge_imports', 'bridge_import_migrations'])

type ProtoRaw = Array<{ number: number; value: number | string }>

export function isProtoDeprecated(field: Field, isEnum = false): boolean {
  const opts = (JSON.parse(field.signature) as ProtoRaw).find((item) => item.number === (isEnum ? 3 : 8))
  return (
    !!opts &&
    wire(Buffer.from(String(opts.value), 'base64')).some((item) => item.number === (isEnum ? 1 : 3) && item.value === 1)
  )
}

function protoDescriptorMeta(field: Field): { label: number; expectedWire: number } {
  const raw = JSON.parse(field.signature) as ProtoRaw
  const label = Number(raw.find((p) => p.number === 4)?.value ?? 1)
  const typeNum = Number(raw.find((p) => p.number === 5)?.value ?? 0)
  const expectedWire = [9, 11, 12].includes(typeNum)
    ? 2
    : [1, 6, 16].includes(typeNum)
      ? 1
      : [2, 7, 15].includes(typeNum)
        ? 5
        : 0
  return { label, expectedWire }
}

/** Decode a packed repeated varint buffer into unsigned bigint values. */
function unpackVarints(buf: Buffer, label: string, problems: string[]): bigint[] {
  const values: bigint[] = []
  let offset = 0
  while (offset < buf.length) {
    let exact = 0n
    let terminated = false
    for (let shift = 0n; offset < buf.length && shift < 70n; shift += 7n) {
      const byte = buf[offset++]!
      exact |= BigInt(byte & 127) << shift
      if ((byte & 128) === 0) {
        terminated = true
        break
      }
    }
    if (!terminated) {
      problems.push(`${label}: truncated packed protobuf varint`)
      break
    }
    values.push(exact)
  }
  return values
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

/** Derive required fields per message from proto2 `LABEL_REQUIRED` (`label === 2`)
 *  in managed-cli.json and `writerRequired` markers in the verified decision table. */
export function derivedProtoRequiredFields(capture: Capture, table?: EngineDecisionTable): Map<string, Set<string>> {
  const map = new Map<string, Set<string>>()
  const add = (id: string, fieldName: string) => {
    const set = map.get(id) ?? new Set<string>()
    set.add(fieldName)
    map.set(id, set)
  }
  for (const [id, def] of Object.entries(capture.definitions)) {
    if (def.kind !== 'message') continue
    for (const [fieldName, field] of Object.entries(def.fields)) {
      if (protoDescriptorMeta(field).label === 2) add(id, fieldName)
    }
  }
  if (table) {
    for (const [id, defDec] of Object.entries(table.definitions)) {
      for (const fieldName of Object.keys(defDec.fields)) {
        if (effectiveFieldDecision(defDec, fieldName)?.writerRequired) add(id, fieldName)
      }
    }
  }
  return map
}

/** Derive `CortexStepType` number → `gemini_coder.Step` payload field name directly from snapshot descriptors. */
export function derivedStepPayloadMap(capture: Capture): Map<number, string> {
  const meta = capture.metadata as Record<string, unknown>
  const stepDef = capture.definitions[typeof meta.step === 'string' ? meta.step : 'gemini_coder.Step']
  const enumDef =
    capture.definitions[typeof meta.stepEnum === 'string' ? meta.stepEnum : 'exa.cortex_pb.CortexStepType']
  const result = new Map<number, string>()
  if (!stepDef || !enumDef) return result
  for (const [enumName, enumField] of Object.entries(enumDef.fields)) {
    if (enumField.number === undefined) continue
    const stem = enumName.replace(/^CORTEX_STEP_TYPE_/, '').toLowerCase()
    if (Object.prototype.hasOwnProperty.call(stepDef.fields, stem)) result.set(enumField.number, stem)
  }
  return result
}

export function checkProtoMessage(
  capture: Capture,
  id: string,
  buf: Buffer,
  label: string,
  problems: string[],
  requiredByDef?: Map<string, Set<string>>,
): Set<string> {
  const seen = new Set<string>()
  const def = capture.definitions[id]
  if (!def || def.kind !== 'message') {
    problems.push(`${label}: missing message ${id}`)
    return seen
  }
  const requiredMap = requiredByDef ?? derivedProtoRequiredFields(capture)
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
    const { label: fieldLabel, expectedWire } = protoDescriptorMeta(field)
    const isPackedRepeated = fieldLabel === 3 && expectedWire !== 2 && item.wire === 2
    if (!isPackedRepeated && item.wire !== expectedWire) {
      problems.push(`${fLabel}: wire type mismatch (expected ${expectedWire}, got ${item.wire})`)
      continue
    }
    if (isPackedRepeated) {
      const payload = item.value as Buffer
      if (expectedWire === 1 && payload.length % 8 !== 0) {
        problems.push(`${fLabel}: invalid packed 64-bit length ${payload.length}`)
      } else if (expectedWire === 5 && payload.length % 4 !== 0) {
        problems.push(`${fLabel}: invalid packed 32-bit length ${payload.length}`)
      } else if (expectedWire === 0) {
        const unpacked = unpackVarints(payload, fLabel, problems)
        for (const ref of field.refs) {
          const target = capture.definitions[ref]
          if (!target) problems.push(`${fLabel}: missing ref ${ref}`)
          else if (target.kind === 'enum') {
            for (const rawVal of unpacked)
              checkProtoEnum(capture, ref, Number(BigInt.asIntN(32, rawVal)), fLabel, problems)
          }
        }
      }
      continue
    }
    for (const ref of field.refs) {
      const target = capture.definitions[ref]
      if (!target) problems.push(`${fLabel}: missing ref ${ref}`)
      else if (target.kind === 'message')
        checkProtoMessage(capture, ref, item.value as Buffer, fLabel, problems, requiredMap)
      else if (target.kind === 'enum')
        checkProtoEnum(capture, ref, Number(BigInt.asIntN(32, BigInt(item.value as number | string))), fLabel, problems)
    }
  }
  for (const req of requiredMap.get(id) ?? []) {
    if (!seen.has(req)) problems.push(`${label}: missing required field ${id}.${req}`)
  }
  return seen
}

export function auditAntigravityWrittenDb(capture: Capture, dbPath: string, table?: EngineDecisionTable): string[] {
  const problems: string[] = []
  const meta = capture.metadata as Record<string, unknown>
  const sqliteSchema = meta.sqliteSchema as Record<string, string[]> | undefined
  if (!sqliteSchema || !Object.keys(sqliteSchema).length) return ['antigravity: snapshot metadata.sqliteSchema missing']
  const nativeTables = new Set(Object.keys(sqliteSchema))
  const requiredMap = derivedProtoRequiredFields(capture, table)
  const payloadMap = derivedStepPayloadMap(capture)
  const stepDefId = typeof meta.step === 'string' ? meta.step : 'gemini_coder.Step'
  const stepEnumId = typeof meta.stepEnum === 'string' ? meta.stepEnum : 'exa.cortex_pb.CortexStepType'
  const db = new Database(dbPath, { readonly: true, fileMustExist: true })
  try {
    const tables = (
      db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as Array<{ name: string }>
    ).map((r) => r.name)
    for (const t of tables) {
      if (!nativeTables.has(t) && !BRIDGE_TABLES.has(t)) {
        problems.push(`antigravity: unexpected SQLite table '${t}'`)
      } else if (nativeTables.has(t)) {
        const expectedCols = new Set(sqliteSchema[t] ?? [])
        for (const col of db.prepare(`PRAGMA table_info("${t}")`).all() as Array<{ name: string }>) {
          if (!expectedCols.has(col.name)) problems.push(`antigravity: unexpected SQLite column '${t}.${col.name}'`)
        }
      }
    }
    const rows = db.prepare('SELECT idx, step_type, status, metadata, step_payload FROM steps').all() as Array<{
      idx: number
      step_type: number
      status: number
      metadata: Buffer
      step_payload: Buffer
    }>
    if (!rows.length) problems.push('antigravity writer emitted no steps')
    for (const row of rows) {
      const label = `antigravity.step[${row.idx}]`
      const stepFields = checkProtoMessage(capture, stepDefId, row.step_payload, label, problems, requiredMap)
      checkProtoMessage(
        capture,
        'exa.cortex_pb.CortexStepMetadata',
        row.metadata,
        `${label}.metadata`,
        problems,
        requiredMap,
      )
      checkProtoEnum(capture, stepEnumId, row.step_type, `${label}.step_type`, problems)
      checkProtoEnum(capture, 'exa.cortex_pb.CortexStepStatus', row.status, `${label}.status`, problems)
      const expectedPayload = payloadMap.get(row.step_type)
      if (expectedPayload && !stepFields.has(expectedPayload))
        problems.push(`${label}: missing required Step.${expectedPayload} for step_type=${row.step_type}`)
    }
    const trajMeta = db.prepare('SELECT trajectory_type, source FROM trajectory_meta').all() as Array<{
      trajectory_type: number
      source: number
    }>
    if (!trajMeta.length) problems.push('antigravity: missing trajectory_meta row')
    for (const m of trajMeta) {
      checkProtoEnum(
        capture,
        'exa.cortex_pb.CortexTrajectoryType',
        m.trajectory_type,
        'trajectory_meta.trajectory_type',
        problems,
      )
      checkProtoEnum(capture, 'exa.cortex_pb.CortexTrajectorySource', m.source, 'trajectory_meta.source', problems)
    }
  } finally {
    db.close()
  }
  return problems
}
