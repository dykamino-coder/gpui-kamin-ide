// Unified field-level decision schema and validator across Claude, Codex and
// Antigravity. Every definition and every field captured in managed-cli.json
// must carry an explicit Bridge decision (`show`, `process`, or `skip`) so new
// or obsolete native journal fields fail CI immediately.
import fs from 'node:fs'
import path from 'node:path'
import { engines, type Capture, type Engine, type Snapshot } from './model.js'

export type FieldAction = 'show' | 'process' | 'skip'

export interface FieldDecision {
  action: FieldAction
  reason: string
  /** Bridge source path(s) reading or projecting this item (`rel/path.ts:sym`). */
  codeRef?: string
  /** Chat renderer path(s) displaying this item (`rel/path.tsx:sym`). */
  chatRef?: string
  /** Proto3/JSON field that Bridge's native transfer writer must always emit. */
  writerRequired?: boolean
}

export interface DefinitionDecision extends FieldDecision {
  /** Every field declared/observed on this definition MUST appear by exact key.
   *  `null` inherits the definition's own action/reason/refs without wildcarding
   *  unknown fields; an object overrides them for that field. */
  fields: Record<string, FieldDecision | null>
}

export interface EngineDecisionTable {
  schemaVersion: 1
  engine: Engine
  clientVersion: string
  definitions: Record<string, DefinitionDecision>
}

const VALID_ACTIONS: ReadonlySet<string> = new Set(['show', 'process', 'skip'])

export function effectiveFieldDecision(def: DefinitionDecision, fieldName: string): FieldDecision | undefined {
  if (!Object.prototype.hasOwnProperty.call(def.fields, fieldName)) return undefined
  const entry = def.fields[fieldName]
  if (entry === null) {
    return {
      action: def.action,
      reason: def.reason,
      ...(def.codeRef ? { codeRef: def.codeRef } : {}),
      ...(def.chatRef ? { chatRef: def.chatRef } : {}),
    }
  }
  return entry
}

function refPaths(ref: string): string[] {
  return ref
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => part.split(':')[0]!.trim())
    .filter(Boolean)
}

function validateRefs(
  label: string,
  decision: FieldDecision,
  repoRoot: string | undefined,
  existingCache: Map<string, boolean>,
  problems: string[],
): void {
  if (!VALID_ACTIONS.has(decision.action)) problems.push(`invalid action on ${label}: ${String(decision.action)}`)
  if (!decision.reason?.trim()) problems.push(`missing reason on ${label}`)
  if ((decision.action === 'show' || decision.action === 'process') && !decision.codeRef?.trim())
    problems.push(`missing codeRef on ${label}`)
  if (decision.action === 'show' && !decision.chatRef?.trim()) problems.push(`missing chatRef on ${label}`)
  if (!repoRoot) return
  for (const [kind, raw] of [
    ['codeRef', decision.codeRef],
    ['chatRef', decision.chatRef],
  ] as const) {
    if (!raw) continue
    for (const rel of refPaths(raw)) {
      let ok = existingCache.get(rel)
      if (ok === undefined) {
        ok = fs.existsSync(path.join(repoRoot, rel))
        existingCache.set(rel, ok)
      }
      if (!ok) problems.push(`broken ${kind} on ${label}: ${rel}`)
    }
  }
}

export function auditDecisionTable(
  capture: Capture,
  table: EngineDecisionTable,
  options: { repoRoot?: string } = {},
): string[] {
  const problems: string[] = []
  const existingCache = new Map<string, boolean>()
  const prefix = table.engine

  if (table.schemaVersion !== 1) problems.push(`${prefix}: unsupported schemaVersion ${String(table.schemaVersion)}`)
  if (table.clientVersion !== capture.version)
    problems.push(`${prefix}: clientVersion ${table.clientVersion} differs from snapshot ${capture.version}`)

  const snapDefs = capture.definitions
  for (const id of Object.keys(snapDefs)) {
    if (!Object.prototype.hasOwnProperty.call(table.definitions, id)) {
      problems.push(`uncovered definition: ${prefix}/${id}`)
    }
  }
  for (const id of Object.keys(table.definitions)) {
    if (!Object.prototype.hasOwnProperty.call(snapDefs, id)) {
      problems.push(`obsolete definition: ${prefix}/${id}`)
    }
  }

  for (const [id, snapDef] of Object.entries(snapDefs)) {
    const defDecision = table.definitions[id]
    if (!defDecision) continue
    validateRefs(`${prefix}/${id}`, defDecision, options.repoRoot, existingCache, problems)

    const snapFields = snapDef.fields
    const decFields = defDecision.fields ?? {}
    for (const [fieldName, snapField] of Object.entries(snapFields)) {
      if (!Object.prototype.hasOwnProperty.call(decFields, fieldName)) {
        problems.push(`uncovered field: ${prefix}/${id}.${fieldName}`)
        continue
      }
      const eff = effectiveFieldDecision(defDecision, fieldName)!
      validateRefs(`${prefix}/${id}.${fieldName}`, eff, options.repoRoot, existingCache, problems)
      if (defDecision.action === 'skip' && eff.action !== 'skip') {
        problems.push(
          `inconsistent field: ${prefix}/${id}.${fieldName} (${eff.action}) inside skip definition ${prefix}/${id}`,
        )
      }
      if (eff.writerRequired && eff.action === 'skip') {
        problems.push(`inconsistent writerRequired on skip field: ${prefix}/${id}.${fieldName}`)
      }
      if (eff.action !== 'skip') {
        for (const ref of snapField.refs) {
          const targetDef = table.definitions[ref]
          if (targetDef && targetDef.action === 'skip') {
            problems.push(
              `inconsistent ref: ${prefix}/${id}.${fieldName} (${eff.action}) references ${ref} (skip)`,
            )
          }
        }
      }
    }
    for (const fieldName of Object.keys(decFields)) {
      if (!Object.prototype.hasOwnProperty.call(snapFields, fieldName)) {
        problems.push(`obsolete field: ${prefix}/${id}.${fieldName}`)
      }
    }
  }

  return problems
}

export function auditAllDecisionTables(
  snapshot: Snapshot,
  tables: Record<Engine, EngineDecisionTable>,
  options: { repoRoot?: string } = {},
): string[] {
  const problems: string[] = []
  for (const engine of engines) {
    const table = tables[engine]
    if (!table) {
      problems.push(`missing decision table: ${engine}`)
      continue
    }
    if (table.engine !== engine) problems.push(`mismatched table engine: expected ${engine}, got ${table.engine}`)
    problems.push(...auditDecisionTable(snapshot.engines[engine], table, options))
  }
  return problems
}

export function expectedClientVersions(serverRoot: string): Record<Engine, string> {
  const claudeJs = fs.readFileSync(path.join(serverRoot, 'src', 'cli-mod', 'hooks', 'version.js'), 'utf8')
  const dockerfile = fs.readFileSync(path.join(serverRoot, 'Dockerfile'), 'utf8')
  const claude = claudeJs.match(/CLI_MOD_VERSION\s*=\s*['"]([^'"]+)['"]/)?.[1]
  const codex = dockerfile.match(/^ARG CODEX_VERSION=(.+)$/m)?.[1]?.trim()
  const antigravity = dockerfile.match(/^ARG AGY_VERSION=(.+)$/m)?.[1]?.trim()
  if (!claude || !codex || !antigravity) throw new Error('Could not parse pinned CLI versions from server sources')
  return { claude, codex, antigravity }
}

export interface DecisionStats {
  definitions: number
  fields: number
  byAction: Record<FieldAction, number>
  uncaptured: number
}

export function summarizeDecisionTable(table: EngineDecisionTable): DecisionStats {
  const byAction: Record<FieldAction, number> = { show: 0, process: 0, skip: 0 }
  let fields = 0
  let uncaptured = 0
  for (const def of Object.values(table.definitions)) {
    for (const fieldName of Object.keys(def.fields)) {
      const eff = effectiveFieldDecision(def, fieldName)!
      fields++
      byAction[eff.action]++
      if (eff.reason.startsWith('format not captured:')) uncaptured++
    }
  }
  return { definitions: Object.keys(table.definitions).length, fields, byAction, uncaptured }
}
