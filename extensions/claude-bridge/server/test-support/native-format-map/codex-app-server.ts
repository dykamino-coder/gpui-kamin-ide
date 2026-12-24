// Extracts Codex app-server protocol definitions (ItemStartedNotification,
// ItemCompletedNotification, ThreadItem and every reachable sub-definition)
// from `codex app-server generate-json-schema --experimental`.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canonical, hash, type Definition, type Field, type Source } from './model.js'

export interface JsonSchemaNode {
  type?: string | string[]
  title?: string
  enum?: unknown[]
  const?: unknown
  $ref?: string
  properties?: Record<string, JsonSchemaNode>
  required?: string[]
  items?: JsonSchemaNode | JsonSchemaNode[]
  additionalProperties?: boolean | JsonSchemaNode
  oneOf?: JsonSchemaNode[]
  anyOf?: JsonSchemaNode[]
  allOf?: JsonSchemaNode[]
  definitions?: Record<string, JsonSchemaNode>
  [key: string]: unknown
}

const APP_SERVER_PREFIX = 'app-server::'
const NOTIFICATION_SCHEMAS = [
  { name: 'ItemStartedNotification', relPath: 'v2/ItemStartedNotification.json' },
  { name: 'ItemCompletedNotification', relPath: 'v2/ItemCompletedNotification.json' },
] as const

function collectRefs(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== 'object') return
  if (Array.isArray(node)) {
    for (const item of node) collectRefs(item, out)
    return
  }
  const obj = node as Record<string, unknown>
  if (typeof obj.$ref === 'string' && obj.$ref.startsWith('#/definitions/')) {
    out.add(`${APP_SERVER_PREFIX}${obj.$ref.slice('#/definitions/'.length)}`)
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k !== '$ref') collectRefs(v, out)
  }
}

function refsOf(node: unknown): string[] {
  const out = new Set<string>()
  collectRefs(node, out)
  return [...out].sort()
}

function collectObjectFields(schema: JsonSchemaNode): Record<string, Field> {
  const fields: Record<string, Field> = {}
  const req = new Set(schema.required ?? [])
  for (const [propName, propSchema] of Object.entries(schema.properties ?? {})) {
    fields[propName] = {
      signature: canonical({ required: req.has(propName), schema: propSchema }),
      refs: refsOf(propSchema),
      evidence: 'code',
    }
  }
  // Collect flattened branch properties (e.g. UserInput::image anyOf [url, fileId]).
  for (const group of [schema.allOf, schema.anyOf, schema.oneOf]) {
    if (!Array.isArray(group)) continue
    for (const branch of group) {
      if (!branch || typeof branch !== 'object' || !branch.properties) continue
      for (const [propName, propSchema] of Object.entries(branch.properties)) {
        if (propName in fields) continue
        fields[propName] = {
          signature: canonical({ required: false, flattened: true, schema: propSchema }),
          refs: refsOf(propSchema),
          evidence: 'code',
        }
      }
    }
  }
  return Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b)))
}

function branchTag(branch: JsonSchemaNode, index: number): string {
  for (const key of ['type', 'mode', 'kind']) {
    const prop = branch.properties?.[key]
    if (Array.isArray(prop?.enum) && prop.enum.length === 1 && typeof prop.enum[0] === 'string') return prop.enum[0]
    if (typeof prop?.const === 'string') return prop.const
  }
  if (Array.isArray(branch.enum) && branch.enum.length === 1 && typeof branch.enum[0] === 'string')
    return branch.enum[0]
  if (typeof branch.const === 'string') return branch.const
  if (typeof branch.type === 'string') return branch.type
  if (typeof branch.title === 'string' && branch.title) return branch.title
  return `variant_${index}`
}

function addSchemaDefinition(
  id: string,
  schema: JsonSchemaNode,
  source: string,
  definitions: Record<string, Definition>,
): void {
  if (definitions[id]) return
  const branches = schema.oneOf ?? schema.anyOf
  if (Array.isArray(branches) && branches.length > 0) {
    const allLiteralEnums = branches.every(
      (b) => !b.properties && Array.isArray(b.enum) && b.enum.length === 1 && typeof b.enum[0] === 'string',
    )
    if (allLiteralEnums) {
      const fields: Record<string, Field> = {}
      for (const b of branches) {
        const val = String(b.enum![0])
        fields[val] = { signature: canonical(b), refs: [], evidence: 'code' }
      }
      definitions[id] = {
        id,
        kind: 'app-server-enum',
        fields: Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))),
        signature: canonical(schema),
        source,
        evidence: 'code',
      }
      return
    }
    const fields: Record<string, Field> = {}
    branches.forEach((branch, index) => {
      const tag = branchTag(branch, index)
      const variantId = `${id}::${tag}`
      if (branch.properties || branch.anyOf || branch.oneOf || branch.allOf) {
        fields[tag] = { signature: canonical(branch), refs: [variantId], evidence: 'code' }
        definitions[variantId] = {
          id: variantId,
          kind: 'app-server-variant',
          fields: collectObjectFields(branch),
          signature: canonical(branch),
          source,
          evidence: 'code',
        }
      } else {
        fields[tag] = { signature: canonical(branch), refs: refsOf(branch), evidence: 'code' }
      }
    })
    definitions[id] = {
      id,
      kind: 'app-server-union',
      fields: Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))),
      signature: canonical(schema),
      source,
      evidence: 'code',
    }
    return
  }

  if (Array.isArray(schema.enum) && schema.enum.length > 0) {
    const fields: Record<string, Field> = {}
    for (const val of schema.enum) {
      const key = String(val)
      fields[key] = { signature: JSON.stringify(val), refs: [], evidence: 'code' }
    }
    definitions[id] = {
      id,
      kind: 'app-server-enum',
      fields: Object.fromEntries(Object.entries(fields).sort(([a], [b]) => a.localeCompare(b))),
      signature: canonical(schema),
      source,
      evidence: 'code',
    }
    return
  }

  if (schema.properties) {
    definitions[id] = {
      id,
      kind: 'app-server-object',
      fields: collectObjectFields(schema),
      signature: canonical(schema),
      source,
      evidence: 'code',
    }
    return
  }

  definitions[id] = {
    id,
    kind: 'app-server-type',
    fields: {},
    signature: canonical(schema),
    source,
    evidence: 'code',
  }
}

export interface CodexAppServerExtract {
  definitions: Record<string, Definition>
  sources: Source[]
}

/** Pure schema converter for Codex app-server JSON Schema outputs. */
export function extractCodexAppServerSchemas(
  entries: ReadonlyArray<{ name: string; relPath: string; rawText: string }>,
): CodexAppServerExtract {
  const definitions: Record<string, Definition> = {}
  const sources: Source[] = []
  for (const { name, relPath, rawText } of entries) {
    const sourceId = `app-server/${relPath}`
    sources.push({ id: sourceId, sha256: hash(rawText), role: 'declaration' })
    const doc = JSON.parse(rawText) as JsonSchemaNode
    definitions[`${APP_SERVER_PREFIX}${name}`] = {
      id: `${APP_SERVER_PREFIX}${name}`,
      kind: 'app-server-notification',
      fields: collectObjectFields(doc),
      signature: canonical({ properties: doc.properties ?? {}, required: doc.required ?? [] }),
      source: sourceId,
      evidence: 'code',
    }
    for (const [defName, defSchema] of Object.entries(doc.definitions ?? {}).sort(([a], [b]) => a.localeCompare(b))) {
      addSchemaDefinition(`${APP_SERVER_PREFIX}${defName}`, defSchema, sourceId, definitions)
    }
  }
  return { definitions, sources }
}

/** Invokes `codex app-server generate-json-schema --experimental` on the pinned binary. */
export function extractCodexAppServerFromBinary(
  binary: string,
  command?: string,
  args: readonly string[] = [],
): CodexAppServerExtract {
  const outDir = mkdtempSync(join(tmpdir(), 'codex-app-server-schema-'))
  try {
    execFileSync(
      command ?? binary,
      [...args, 'app-server', 'generate-json-schema', '--experimental', '--out', outDir],
      {
        encoding: 'utf8',
        timeout: 30000,
        maxBuffer: 10 * 1024 * 1024,
      },
    )
    const entries = NOTIFICATION_SCHEMAS.map(({ name, relPath }) => ({
      name,
      relPath,
      rawText: readFileSync(join(outDir, relPath), 'utf8'),
    }))
    return extractCodexAppServerSchemas(entries)
  } finally {
    rmSync(outDir, { recursive: true, force: true })
  }
}
