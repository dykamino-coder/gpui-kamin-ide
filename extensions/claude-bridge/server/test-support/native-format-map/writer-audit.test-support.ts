// Unified native journal writer audit across Claude, Codex and Antigravity.
// Feeds one canonical multi-engine conversation through each engine's actual
// transfer writer and checks every emitted type, field, enum and required key
// against the pinned managed-cli.json snapshot (no hardcoded schema maps).
import type { Capture } from './model.js'
import type { LogItem } from '../../src/core/conversation/unified-log.js'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import type { CodexItem } from '../../src/core/pty/codex-continuation.js'
export {
  auditAntigravityWrittenDb,
  checkProtoEnum,
  checkProtoMessage,
  derivedProtoRequiredFields,
  derivedStepPayloadMap,
  isProtoDeprecated,
} from './writer-audit-proto.test-support.js'

interface ClaudeWriterSchema {
  requiredTop: string[]
  userMessageKeys: string[]
  assistantMessageRequired: string[]
  usageNumericKeys: string[]
}

const toSnake = (name: string) => name.replace(/([a-z0-9])([A-Z])/g, '$1_$2').toLowerCase()

/** Derive `type` discriminator → Rust variant definition id directly from a Rust enum in managed-cli.json. */
function derivedRustVariants(capture: Capture, enumId: string): Record<string, string> {
  const def = capture.definitions[enumId]
  if (!def || def.kind !== 'enum') return {}
  const map: Record<string, string> = {}
  for (const [variantName, field] of Object.entries(def.fields)) {
    const target = field.refs.find((r) => r.endsWith(`::${variantName}`)) ?? field.refs[0]
    if (target) map[toSnake(variantName)] = target
  }
  return map
}

/** Canonical multi-engine conversation exercising text, images, tool calls,
 *  tool results, errors and thinking (which transfer omits). */
export function canonicalTransferItems(): LogItem[] {
  const images = [
    { type: 'image', source: { type: 'base64', media_type: 'image/png', data: 'aGVsbG8=' } },
    { type: 'image', source: { type: 'url', url: 'data:image/png;base64,aGVsbG8=' } },
    { type: 'image', source: { type: 'url', url: 'https://example.test/image.png' } },
  ]
  const entries = [
    { role: 'user', content: [{ type: 'text', text: 'Inspect this image and read the file.' }, ...images] },
    {
      role: 'assistant',
      content: [
        { type: 'thinking', thinking: 'Internal reasoning omitted from native transfer.' },
        { type: 'text', text: 'Reading the file now.' },
        ...images,
        { type: 'tool_use', id: 'call:ok:1', name: 'mcp__bridge__Read', input: { file_path: '/x.png' } },
        { type: 'tool_use', id: 'call_err', name: 'custom_tool', input: { flag: true } },
      ],
    },
    {
      role: 'user',
      content: [
        { type: 'tool_result', tool_use_id: 'call:ok:1', content: [{ type: 'text', text: 'ok' }, ...images] },
        { type: 'tool_result', tool_use_id: 'call_err', is_error: true, content: 'permission denied' },
      ],
    },
  ]
  const base = entries.map((message, i) => ({
    offset: i * 100,
    end: (i + 1) * 100,
    entry: { uuid: `canonical-${i}`, timestamp: '2026-12-01T12:00:00.123Z', type: message.role, message },
  })) as LogItem[]
  return [
    ...base,
    {
      offset: base.length * 100,
      end: (base.length + 1) * 100,
      entry: {
        uuid: '00000000-0000-4000-8000-000000000099',
        timestamp: '2026-12-01T12:01:00.000Z',
        type: 'system',
        subtype: 'engine_switch',
        fromEngine: 'claude',
        fromModel: 'claude-sonnet-4-6',
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
        level: 'info',
        content: '→ gemini-4-neon-high',
      } as unknown as JsonlEntry,
    },
  ]
}

function checkClaudeBlock(block: Record<string, unknown>, label: string, problems: string[]): void {
  const type = block.type
  if (type === 'text') {
    if (typeof block.text !== 'string') problems.push(`${label}: missing text`)
    for (const k of Object.keys(block)) if (!['type', 'text'].includes(k)) problems.push(`${label}: unknown key ${k}`)
  } else if (type === 'image') {
    const src = block.source as Record<string, unknown> | undefined
    if (src?.type !== 'base64' || typeof src.media_type !== 'string' || typeof src.data !== 'string')
      problems.push(`${label}: invalid Claude image source`)
  } else if (type === 'tool_use') {
    if (typeof block.id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(block.id))
      problems.push(`${label}: invalid tool_use.id`)
    if (typeof block.name !== 'string' || !block.input || typeof block.input !== 'object')
      problems.push(`${label}: missing tool_use name/input`)
    for (const k of Object.keys(block))
      if (!['type', 'id', 'name', 'input'].includes(k)) problems.push(`${label}: unknown key ${k}`)
  } else if (type === 'tool_result') {
    if (typeof block.tool_use_id !== 'string' || block.content === undefined)
      problems.push(`${label}: missing tool_result tool_use_id/content`)
    for (const k of Object.keys(block))
      if (!['type', 'tool_use_id', 'content', 'is_error'].includes(k)) problems.push(`${label}: unknown key ${k}`)
    if (Array.isArray(block.content))
      block.content.forEach((b, i) =>
        checkClaudeBlock(b as Record<string, unknown>, `${label}.content[${i}]`, problems),
      )
  } else {
    problems.push(`${label}: unsupported block type ${String(type)}`)
  }
}

export function auditClaudeWrittenRecords(capture: Capture, records: readonly JsonlEntry[]): string[] {
  const problems: string[] = []
  if (!records.length) return ['claude writer emitted no records']
  const writerSchema = (capture.metadata as Record<string, unknown>).writerSchema as ClaudeWriterSchema | undefined
  if (!writerSchema) return ['claude: snapshot metadata.writerSchema missing']
  const userMsgAllowed = new Set(writerSchema.userMessageKeys)
  const assistantMsgAllowed = new Set(writerSchema.assistantMessageRequired)

  records.forEach((rec, i) => {
    const label = `claude[${i}]`
    const kind = rec.type
    const sampleDef = capture.definitions[`sample::native-history::${kind}`]
    if (!capture.definitions[`reader::${kind}`] || !sampleDef) {
      problems.push(`${label}: type '${kind}' missing from Claude snapshot`)
      return
    }
    const allowedTop = new Set(Object.keys(sampleDef.fields).filter((k) => !k.includes('.')))
    const raw = rec as unknown as Record<string, unknown>
    for (const key of Object.keys(raw))
      if (!allowedTop.has(key)) problems.push(`${label}: unknown field '${key}' not in Claude ${kind} snapshot`)
    for (const req of writerSchema.requiredTop)
      if (!(req in raw)) problems.push(`${label}: missing required field '${req}'`)
    const msg = raw.message as Record<string, unknown> | undefined
    if (!msg || typeof msg !== 'object') {
      problems.push(`${label}: invalid message object`)
      return
    }
    if (kind === 'user') {
      for (const k of Object.keys(msg)) if (!userMsgAllowed.has(k)) problems.push(`${label}: unknown message.${k}`)
      for (const req of writerSchema.userMessageKeys)
        if (!(req in msg)) problems.push(`${label}: missing user message.${req}`)
      if (msg.role !== 'user') problems.push(`${label}: invalid user message.role`)
    } else if (kind === 'assistant') {
      for (const k of Object.keys(msg)) if (!assistantMsgAllowed.has(k)) problems.push(`${label}: unknown message.${k}`)
      for (const req of writerSchema.assistantMessageRequired)
        if (!(req in msg)) problems.push(`${label}: missing required message.${req}`)
      const usage = msg.usage as Record<string, unknown> | undefined
      if (usage && typeof usage === 'object') {
        for (const k of writerSchema.usageNumericKeys)
          if (typeof usage[k] !== 'number') problems.push(`${label}: missing usage.${k}`)
      }
    }
    if (Array.isArray(msg.content))
      msg.content.forEach((b, j) => checkClaudeBlock(b as Record<string, unknown>, `${label}.content[${j}]`, problems))
  })
  return problems
}

const isRequiredRustField = (sig: string) => !/\bOption\s*</.test(sig) && !/serde\s*\([^)]*\bdefault\b/.test(sig)

function checkRustObject(
  capture: Capture,
  defId: string,
  obj: Record<string, unknown>,
  label: string,
  problems: string[],
): void {
  const def = capture.definitions[defId]
  if (!def) {
    problems.push(`${label}: missing Codex snapshot definition ${defId}`)
    return
  }
  const allowed = new Set<string>(['type'])
  const required = new Set<string>()
  const flattenedGroups: Array<Set<string>[]> = []
  for (const [name, field] of Object.entries(def.fields)) {
    if (!/serde\s*\([^)]*\bflatten\b/.test(field.signature)) {
      allowed.add(name)
      if (isRequiredRustField(field.signature)) required.add(name)
      continue
    }
    const group: Set<string>[] = []
    for (const ref of field.refs) {
      const target = capture.definitions[ref]
      if (!target) continue
      const variants =
        target.kind === 'enum'
          ? Object.values(target.fields).flatMap((v) => v.refs.map((r) => capture.definitions[r]).filter((d) => !!d))
          : [target]
      for (const vDef of variants) {
        const vReq = new Set<string>()
        for (const [vn, vf] of Object.entries(vDef.fields)) {
          allowed.add(vn)
          if (isRequiredRustField(vf.signature)) vReq.add(vn)
        }
        group.push(vReq)
      }
    }
    if (group.length) flattenedGroups.push(group)
  }
  for (const key of Object.keys(obj))
    if (!allowed.has(key)) problems.push(`${label}: unknown field '${key}' not in ${defId}`)
  for (const req of required)
    if (obj[req] === undefined) problems.push(`${label}: missing required field '${req}' for ${defId}`)
  for (const group of flattenedGroups) {
    if (!group.some((reqSet) => [...reqSet].every((k) => obj[k] !== undefined)))
      problems.push(`${label}: missing required flattened fields for ${defId}`)
  }
}

export function auditCodexWrittenItems(capture: Capture, items: readonly CodexItem[]): string[] {
  const problems: string[] = []
  if (!items.length) return ['codex writer emitted no items']
  const itemVariants = derivedRustVariants(capture, 'codex-rs/protocol/src/models.rs::ResponseItem')
  const contentVariants = derivedRustVariants(capture, 'codex-rs/protocol/src/models.rs::ContentItem')
  const outputVariants = derivedRustVariants(capture, 'codex-rs/protocol/src/models.rs::FunctionCallOutputContentItem')
  items.forEach((item, i) => {
    const label = `codex[${i}]`
    const defId = itemVariants[item.type]
    if (!defId) {
      problems.push(`${label}: unsupported Codex item type '${item.type}'`)
      return
    }
    checkRustObject(capture, defId, item as unknown as Record<string, unknown>, label, problems)
    if (item.type === 'message' && Array.isArray(item.content)) {
      item.content.forEach((part, j) => {
        const pDef = contentVariants[part.type]
        if (!pDef) problems.push(`${label}.content[${j}]: unknown ContentItem type '${part.type}'`)
        else
          checkRustObject(capture, pDef, part as unknown as Record<string, unknown>, `${label}.content[${j}]`, problems)
      })
    } else if (item.type === 'function_call_output' && Array.isArray(item.output)) {
      item.output.forEach((part, j) => {
        const pDef = outputVariants[part.type]
        if (!pDef) problems.push(`${label}.output[${j}]: unknown FunctionCallOutputContentItem '${part.type}'`)
        else
          checkRustObject(capture, pDef, part as unknown as Record<string, unknown>, `${label}.output[${j}]`, problems)
      })
    }
  })
  return problems
}
