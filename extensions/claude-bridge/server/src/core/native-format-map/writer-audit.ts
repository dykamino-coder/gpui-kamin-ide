// Unified native journal writer audit across Claude, Codex and Antigravity.
// Feeds one canonical multi-engine conversation through each engine's actual
// transfer writer and checks every emitted type, field, enum and required key
// against the pinned managed-cli.json snapshot.
import type { Capture } from './model.js'
import type { LogItem } from '../conversation/unified-log.js'
import type { JsonlEntry } from '../../shared/jsonl-types.js'
import type { CodexItem } from '../pty/codex-continuation.js'
export { auditAntigravityWrittenDb, checkProtoEnum, checkProtoMessage, isProtoDeprecated } from './writer-audit-proto.js'

const CLAUDE_REQUIRED_TOP = [
  'type',
  'uuid',
  'parentUuid',
  'isSidechain',
  'userType',
  'cwd',
  'sessionId',
  'timestamp',
  'message',
] as const
const CLAUDE_USER_MSG_KEYS = new Set(['role', 'content'])
const CLAUDE_ASSISTANT_MSG_REQUIRED = [
  'id',
  'type',
  'role',
  'model',
  'content',
  'stop_reason',
  'stop_sequence',
  'usage',
] as const
const CLAUDE_USAGE_KEYS = ['input_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens', 'output_tokens']

const CODEX_ITEM_VARIANT: Record<string, string> = {
  message: 'codex-rs/protocol/src/models.rs::ResponseItem::Message',
  function_call: 'codex-rs/protocol/src/models.rs::ResponseItem::FunctionCall',
  function_call_output: 'codex-rs/protocol/src/models.rs::ResponseItem::FunctionCallOutput',
}
const CODEX_CONTENT_VARIANT: Record<string, string> = {
  input_text: 'codex-rs/protocol/src/models.rs::ContentItem::InputText',
  output_text: 'codex-rs/protocol/src/models.rs::ContentItem::OutputText',
  input_image: 'codex-rs/protocol/src/models.rs::ContentItem::InputImage',
}
const CODEX_OUTPUT_VARIANT: Record<string, string> = {
  input_text: 'codex-rs/protocol/src/models.rs::FunctionCallOutputContentItem::InputText',
  input_image: 'codex-rs/protocol/src/models.rs::FunctionCallOutputContentItem::InputImage',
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
  return entries.map((message, i) => ({
    offset: i * 100,
    end: (i + 1) * 100,
    entry: { uuid: `canonical-${i}`, timestamp: '2026-12-01T12:00:00.123Z', type: message.role, message },
  })) as LogItem[]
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
      block.content.forEach((b, i) => checkClaudeBlock(b as Record<string, unknown>, `${label}.content[${i}]`, problems))
  } else {
    problems.push(`${label}: unsupported block type ${String(type)}`)
  }
}

export function auditClaudeWrittenRecords(capture: Capture, records: readonly JsonlEntry[]): string[] {
  const problems: string[] = []
  if (!records.length) return ['claude writer emitted no records']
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
    for (const req of CLAUDE_REQUIRED_TOP) if (!(req in raw)) problems.push(`${label}: missing required field '${req}'`)
    const msg = raw.message as Record<string, unknown> | undefined
    if (!msg || typeof msg !== 'object') {
      problems.push(`${label}: invalid message object`)
      return
    }
    if (kind === 'user') {
      for (const k of Object.keys(msg)) if (!CLAUDE_USER_MSG_KEYS.has(k)) problems.push(`${label}: unknown message.${k}`)
      if (msg.role !== 'user' || msg.content === undefined) problems.push(`${label}: missing user message.role/content`)
    } else if (kind === 'assistant') {
      const allowedMsg = new Set<string>(CLAUDE_ASSISTANT_MSG_REQUIRED)
      for (const k of Object.keys(msg)) if (!allowedMsg.has(k)) problems.push(`${label}: unknown message.${k}`)
      for (const req of CLAUDE_ASSISTANT_MSG_REQUIRED)
        if (!(req in msg)) problems.push(`${label}: missing required message.${req}`)
      const usage = msg.usage as Record<string, unknown> | undefined
      if (usage && typeof usage === 'object') {
        for (const k of CLAUDE_USAGE_KEYS) if (typeof usage[k] !== 'number') problems.push(`${label}: missing usage.${k}`)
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
  extraRequired: readonly string[] = [],
): void {
  const def = capture.definitions[defId]
  if (!def) {
    problems.push(`${label}: missing Codex snapshot definition ${defId}`)
    return
  }
  const allowed = new Set<string>(['type'])
  const required = new Set<string>(extraRequired)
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
  items.forEach((item, i) => {
    const label = `codex[${i}]`
    const defId = CODEX_ITEM_VARIANT[item.type]
    if (!defId) {
      problems.push(`${label}: unsupported Codex item type '${item.type}'`)
      return
    }
    checkRustObject(capture, defId, item as unknown as Record<string, unknown>, label, problems, item.type === 'function_call_output' ? ['call_id'] : [])
    if (item.type === 'message' && Array.isArray(item.content)) {
      item.content.forEach((part, j) => {
        const pDef = CODEX_CONTENT_VARIANT[part.type]
        if (!pDef) problems.push(`${label}.content[${j}]: unknown ContentItem type '${part.type}'`)
        else checkRustObject(capture, pDef, part as unknown as Record<string, unknown>, `${label}.content[${j}]`, problems)
      })
    } else if (item.type === 'function_call_output' && Array.isArray(item.output)) {
      item.output.forEach((part, j) => {
        const pDef = CODEX_OUTPUT_VARIANT[part.type]
        if (!pDef) problems.push(`${label}.output[${j}]: unknown FunctionCallOutputContentItem '${part.type}'`)
        else checkRustObject(capture, pDef, part as unknown as Record<string, unknown>, `${label}.output[${j}]`, problems)
      })
    }
  })
  return problems
}
