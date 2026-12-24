// Deterministic generator for per-engine native journal field decision tables
// (`data/decisions/{claude,codex,antigravity}.json`) from `data/managed-cli.json`
// and the compact human-maintained `data/decision-overrides.json`.
import fs from 'node:fs'
import path from 'node:path'
import { stepKind } from '../../src/core/pty/antigravity-steps.js'
import type { DefinitionDecision, EngineDecisionTable, FieldDecision } from './field-decisions.js'
import { engines, protobufStepEnum, type Capture, type Engine, type Snapshot } from './model.js'

export interface DefinitionOverride {
  action: FieldDecision['action']
  reason: string
  codeRef?: string
  chatRef?: string
  /** Optional decision applied to fields not listed in `fields`; omit to inherit (`null`). */
  defaultField?: FieldDecision
  fields?: Record<string, FieldDecision | null>
}

export interface EngineDecisionOverrides {
  defaultDefinition: FieldDecision
  kindDefaults?: Record<string, FieldDecision>
  /** Optional prefix-based default decisions (longest matching prefix wins). */
  prefixDefaults?: Record<string, FieldDecision>
  definitions: Record<string, DefinitionOverride>
}

export interface DecisionOverridesFile {
  schemaVersion: 1
  engines: Record<Engine, EngineDecisionOverrides>
}

function cleanDecision(d: FieldDecision): FieldDecision {
  return {
    action: d.action,
    reason: d.reason,
    ...(d.codeRef ? { codeRef: d.codeRef } : {}),
    ...(d.chatRef ? { chatRef: d.chatRef } : {}),
    ...(d.writerRequired ? { writerRequired: true } : {}),
  }
}

function sameDecision(a: FieldDecision, b: FieldDecision): boolean {
  return (
    a.action === b.action &&
    a.reason === b.reason &&
    (a.codeRef ?? '') === (b.codeRef ?? '') &&
    (a.chatRef ?? '') === (b.chatRef ?? '') &&
    Boolean(a.writerRequired) === Boolean(b.writerRequired)
  )
}

function antigravityStepTypeDecision(enumFieldName: string): FieldDecision {
  const short = enumFieldName.replace(/^CORTEX_STEP_TYPE_/, '')
  const kind = stepKind(short)
  if (kind === 'user') {
    return {
      action: 'show',
      reason: 'User input step projected from transcript_full.jsonl to user chat entry',
      codeRef:
        'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
      chatRef: 'webview/src/components/jsonl-viewer/UserEntry.tsx:UserEntry',
    }
  }
  if (kind === 'planner') {
    return {
      action: 'show',
      reason: 'Planner response step projected from transcript_full.jsonl to assistant text/thinking/tool_use',
      codeRef:
        'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
      chatRef: 'webview/src/components/jsonl-viewer/AssistantEntry.tsx:AssistantEntry',
    }
  }
  if (kind === 'error') {
    return {
      action: 'show',
      reason: 'CLI error step projected from transcript_full.jsonl to error turn note',
      codeRef:
        'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
      chatRef: 'webview/src/components/jsonl-viewer/SystemEntry.tsx:SystemEntry',
    }
  }
  if (kind === 'compact') {
    return {
      action: 'show',
      reason: 'Compaction checkpoint projected from transcript_full.jsonl to compact_boundary and collapsed summary',
      codeRef:
        'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
      chatRef: 'webview/src/components/jsonl-viewer/SystemEntry.tsx:SystemEntry',
    }
  }
  if (kind === 'context') {
    return {
      action: 'process',
      reason: 'Model context step persisted as hidden isMeta entry for history fidelity',
      codeRef:
        'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
    }
  }
  if (kind === 'silent') {
    return {
      action: 'skip',
      reason: 'Silent bookkeeping step (stepKind=silent); not written to unified chat journal',
    }
  }
  // Both known tool steps (`kind === 'tool'`) and sentinel/unknown fallback (`kind === null`) surface as tool cards.
  return {
    action: 'show',
    reason:
      kind === 'tool'
        ? 'Tool execution step projected from transcript_full.jsonl to tool_result card'
        : 'Sentinel/unknown step type surfaced via unsupported-step tool card fallback',
    codeRef:
      'server/src/core/pty/antigravity-steps.ts:stepKind, server/src/core/pty/antigravity-step-entries.ts:projectStep',
    chatRef: 'webview/src/components/jsonl-viewer/JsonlToolUse.tsx:JsonlToolUse',
  }
}

/** How each engine's native step types project into the chat, for an engine
 *  whose journal names its steps in an enum (protobufStepEnum); null: none. */
const STEP_DECISIONS: Readonly<Record<Engine, ((enumFieldName: string) => FieldDecision) | null>> = {
  claude: null,
  codex: null,
  antigravity: antigravityStepTypeDecision,
}

function prefixDefault(id: string, prefixes: Record<string, FieldDecision> | undefined): FieldDecision | undefined {
  if (!prefixes) return undefined
  let bestKey = ''
  let best: FieldDecision | undefined
  for (const [prefix, decision] of Object.entries(prefixes)) {
    if (id.startsWith(prefix) && prefix.length > bestKey.length) {
      bestKey = prefix
      best = decision
    }
  }
  return best
}

export function loadDecisionOverrides(filePath: string): DecisionOverridesFile {
  return JSON.parse(fs.readFileSync(filePath, 'utf8')) as DecisionOverridesFile
}

export function generateDecisionTable(
  engine: Engine,
  capture: Capture,
  overrides: EngineDecisionOverrides,
): EngineDecisionTable {
  const definitions: Record<string, DefinitionDecision> = {}
  const stepDecision = STEP_DECISIONS[engine]

  // Ensure override keys don't silently go stale.
  for (const id of Object.keys(overrides.definitions)) {
    if (!Object.prototype.hasOwnProperty.call(capture.definitions, id)) {
      throw new Error(`Obsolete override definition ${engine}/${id} not present in snapshot`)
    }
  }

  for (const id of Object.keys(capture.definitions).sort((a, b) => a.localeCompare(b))) {
    const snapDef = capture.definitions[id]!
    const override = overrides.definitions[id]

    let base: FieldDecision
    if (override) {
      base = cleanDecision(override)
    } else if (stepDecision && snapDef.kind === 'step-variant' && id.includes('::')) {
      base = cleanDecision(stepDecision(id.split('::')[1]!))
    } else {
      const fromPrefix = prefixDefault(id, overrides.prefixDefaults)
      const fromKind = overrides.kindDefaults?.[snapDef.kind]
      base = cleanDecision(fromPrefix ?? fromKind ?? overrides.defaultDefinition)
    }

    if (override?.fields) {
      for (const fName of Object.keys(override.fields)) {
        if (!Object.prototype.hasOwnProperty.call(snapDef.fields, fName)) {
          throw new Error(`Obsolete override field ${engine}/${id}.${fName} not present in snapshot`)
        }
      }
    }

    const fields: Record<string, FieldDecision | null> = {}
    for (const fName of Object.keys(snapDef.fields).sort((a, b) => a.localeCompare(b))) {
      let resolved: FieldDecision | null
      if (override?.fields && Object.prototype.hasOwnProperty.call(override.fields, fName)) {
        const entry = override.fields[fName]
        resolved = entry === null || entry === undefined ? null : cleanDecision(entry)
      } else if (stepDecision && id === protobufStepEnum[engine]) {
        resolved = cleanDecision(stepDecision(fName))
      } else if (override?.defaultField) {
        resolved = cleanDecision(override.defaultField)
      } else {
        resolved = null
      }
      fields[fName] = resolved && sameDecision(resolved, base) ? null : resolved
    }

    definitions[id] = {
      ...base,
      fields,
    }
  }

  return {
    schemaVersion: 1,
    engine,
    clientVersion: capture.version,
    definitions,
  }
}

export function generateAllDecisionTables(
  snapshot: Snapshot,
  overrides: DecisionOverridesFile,
): Record<Engine, EngineDecisionTable> {
  return Object.fromEntries(
    engines.map((engine) => [
      engine,
      generateDecisionTable(engine, snapshot.engines[engine], overrides.engines[engine]),
    ]),
  ) as Record<Engine, EngineDecisionTable>
}

export function writeDecisionTables(
  snapshot: Snapshot,
  overrides: DecisionOverridesFile,
  outDir: string,
): Record<Engine, EngineDecisionTable> {
  fs.mkdirSync(outDir, { recursive: true })
  const tables = generateAllDecisionTables(snapshot, overrides)
  for (const engine of engines) {
    fs.writeFileSync(path.join(outDir, `${engine}.json`), `${JSON.stringify(tables[engine], null, 2)}\n`, 'utf8')
  }
  return tables
}
