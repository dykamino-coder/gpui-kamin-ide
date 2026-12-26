// Single unified native-journal coverage and writer verification test across
// Claude, Codex/ChatGPT and Antigravity. Fails when any captured native record
// type or field (including Codex app-server ThreadItem and Antigravity
// transcript_full.jsonl) lacks an explicit Bridge decision, when an obsolete
// entry stays in a decision table, when show/process/skip decisions contradict
// referenced definitions, when generated tables drift from decision-overrides,
// or when any transfer writer emits unknown/deprecated fields or omits required
// native fields.
import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import Database from 'better-sqlite3'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  auditAllDecisionTables,
  auditDecisionTable,
  expectedClientVersions,
  summarizeDecisionTable,
  type EngineDecisionTable,
} from './field-decisions.js'
import { generateAllDecisionTables, loadDecisionOverrides } from './generate-decisions.js'
import {
  auditAntigravityWrittenDb,
  auditClaudeWrittenRecords,
  auditCodexWrittenItems,
  canonicalTransferItems,
  checkProtoMessage,
  derivedProtoRequiredFields,
  derivedStepPayloadMap,
} from './writer-audit.test-support.js'
import { engines, type Engine, type Snapshot } from './model.js'
import { claudeRecords } from '../../src/core/pty/claude-journal.js'
import { codexItems } from '../../src/core/pty/codex-continuation.js'
import { antigravityDatabase } from '../../src/core/pty/antigravity-database.js'
import { antigravityContinuation } from '../../src/core/pty/antigravity-journal.js'

vi.mock('../../src/core/conversation/media', async (real) => ({
  ...(await real<object>()),
  nativeMedia: async <T>(i: T) => i,
}))

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(HERE, '../..')
const BRIDGE_ROOT = path.resolve(SERVER_ROOT, '..')
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(HERE, 'data/managed-cli.json'), 'utf8')) as Snapshot
const OVERRIDES = loadDecisionOverrides(path.join(HERE, 'data/decision-overrides.json'))
const TABLES = Object.fromEntries(
  engines.map((engine) => [
    engine,
    JSON.parse(fs.readFileSync(path.join(HERE, `data/decisions/${engine}.json`), 'utf8')) as EngineDecisionTable,
  ]),
) as Record<Engine, EngineDecisionTable>

let tempHome = ''
afterEach(() => {
  vi.unstubAllEnvs()
  if (tempHome) {
    fs.rmSync(tempHome, { recursive: true, force: true })
    tempHome = ''
  }
})

describe('unified native journal field coverage (Claude, Codex, Antigravity)', () => {
  it('pins matching client versions across Dockerfile/version.js, managed-cli.json and decision tables', () => {
    const pinned = expectedClientVersions(SERVER_ROOT)
    for (const engine of engines) {
      expect(SNAPSHOT.engines[engine].version).toBe(pinned[engine])
      expect(TABLES[engine].clientVersion).toBe(pinned[engine])
    }
  })

  it('captures live chat formats (Codex app-server ThreadItem & Antigravity transcript_full.jsonl) in managed-cli.json', () => {
    expect(SNAPSHOT.engines.codex.definitions['app-server::ThreadItem']).toBeDefined()
    expect(SNAPSHOT.engines.codex.definitions['app-server::ThreadItem::commandExecution']).toBeDefined()
    expect(SNAPSHOT.engines.codex.definitions['app-server::ItemCompletedNotification']).toBeDefined()
    expect(SNAPSHOT.engines.antigravity.definitions['transcript::chatconverters.stepSummary']).toBeDefined()
    expect(SNAPSHOT.engines.antigravity.definitions['transcript::chatconverters.toolCallSummary']).toBeDefined()
    expect(SNAPSHOT.engines.antigravity.definitions['transcript::chatconverters.mediaSummary']).toBeDefined()
    const stepSummary = SNAPSHOT.engines.antigravity.definitions['transcript::chatconverters.stepSummary']!
    for (const key of ['error_code', 'exit_code', 'tool_calls', 'thinking', 'media', 'model']) {
      expect(stepSummary.fields[key]).toBeDefined()
    }
  })

  it('reproduces committed decision tables deterministically from managed-cli.json + decision-overrides.json', () => {
    const regenerated = generateAllDecisionTables(SNAPSHOT, OVERRIDES)
    for (const engine of engines) {
      expect(TABLES[engine]).toEqual(regenerated[engine])
    }
  })

  it('assigns an explicit, ref-verified, consistent Bridge decision to every definition and field of all three engines', () => {
    const problems = auditAllDecisionTables(SNAPSHOT, TABLES, { repoRoot: BRIDGE_ROOT })
    expect(problems).toEqual([])
    for (const engine of engines) {
      const stats = summarizeDecisionTable(TABLES[engine])
      expect(stats.definitions).toBe(Object.keys(SNAPSHOT.engines[engine].definitions).length)
      expect(stats.byAction.show).toBeGreaterThan(0)
      expect(stats.byAction.process).toBeGreaterThan(0)
      expect(stats.byAction.skip).toBeGreaterThan(0)
    }
  })

  it.each(engines)(
    'fails immediately when %s gains an uncovered field or definition or keeps an obsolete one',
    (engine) => {
      const capture = structuredClone(SNAPSHOT.engines[engine])
      const table = structuredClone(TABLES[engine])
      const firstWithFields = Object.entries(capture.definitions).find(
        ([, def]) => Object.keys(def.fields).length > 0,
      )![0]

      capture.definitions[firstWithFields]!.fields['__newly_added_field__'] = { signature: 'string', refs: [] }
      expect(auditDecisionTable(capture, table)).toContain(
        `uncovered field: ${engine}/${firstWithFields}.__newly_added_field__`,
      )

      capture.definitions['__newly_added_record__'] = {
        id: '__newly_added_record__',
        kind: 'record',
        fields: {},
        signature: 'record',
        source: 'test',
        evidence: 'code',
      }
      expect(auditDecisionTable(capture, table)).toContain(`uncovered definition: ${engine}/__newly_added_record__`)

      const cleanCapture = SNAPSHOT.engines[engine]
      table.definitions[firstWithFields]!.fields['__obsolete_field__'] = { action: 'skip', reason: 'stale' }
      table.definitions['__obsolete_record__'] = { action: 'skip', reason: 'stale', fields: {} }
      const obsoleteProblems = auditDecisionTable(cleanCapture, table)
      expect(obsoleteProblems).toContain(`obsolete field: ${engine}/${firstWithFields}.__obsolete_field__`)
      expect(obsoleteProblems).toContain(`obsolete definition: ${engine}/__obsolete_record__`)
    },
  )

  it('fails immediately when Codex ThreadItem or Antigravity transcript_full.jsonl gains a new field', () => {
    const codexCapture = structuredClone(SNAPSHOT.engines.codex)
    codexCapture.definitions['app-server::ThreadItem::commandExecution']!.fields['__new_codex_field__'] = {
      signature: 'string',
      refs: [],
    }
    expect(auditDecisionTable(codexCapture, TABLES.codex)).toContain(
      'uncovered field: codex/app-server::ThreadItem::commandExecution.__new_codex_field__',
    )

    const agyCapture = structuredClone(SNAPSHOT.engines.antigravity)
    agyCapture.definitions['transcript::chatconverters.stepSummary']!.fields['__new_transcript_field__'] = {
      signature: 'string',
      refs: [],
    }
    expect(auditDecisionTable(agyCapture, TABLES.antigravity)).toContain(
      'uncovered field: antigravity/transcript::chatconverters.stepSummary.__new_transcript_field__',
    )
  })

  it('rejects show/process -> skip contradictions between a field and its referenced definition or owning definition', () => {
    // 1. Show field referencing a skip definition
    const codexTable = structuredClone(TABLES.codex)
    codexTable.definitions['app-server::ThreadItem::commandExecution'] = {
      ...codexTable.definitions['app-server::ThreadItem::commandExecution']!,
      action: 'skip',
      reason: 'forced contradiction',
      codeRef: undefined,
      chatRef: undefined,
      fields: Object.fromEntries(
        Object.keys(codexTable.definitions['app-server::ThreadItem::commandExecution']!.fields).map((k) => [k, null]),
      ),
    }
    expect(auditDecisionTable(SNAPSHOT.engines.codex, codexTable)).toContain(
      'inconsistent ref: codex/app-server::ThreadItem.commandExecution (show) references app-server::ThreadItem::commandExecution (skip)',
    )

    // 2. Show field inside a skip definition
    const agyTable = structuredClone(TABLES.antigravity)
    agyTable.definitions['transcript::chatconverters.mediaSummary'] = {
      action: 'skip',
      reason: 'forced container contradiction',
      fields: {
        mime_type: null,
        uri: {
          action: 'show',
          reason: 'contradicts skip parent',
          codeRef: 'server/src/core/pty/antigravity-step-entries.ts:stepMedia',
          chatRef: 'webview/src/components/jsonl-viewer/ToolResultBlock.tsx:ToolResultBlock',
        },
      },
    }
    const agyErrs = auditDecisionTable(SNAPSHOT.engines.antigravity, agyTable)
    expect(agyErrs).toContain(
      'inconsistent field: antigravity/transcript::chatconverters.mediaSummary.uri (show) inside skip definition antigravity/transcript::chatconverters.mediaSummary',
    )
    expect(agyErrs).toContain(
      'inconsistent ref: antigravity/transcript::chatconverters.stepSummary.media (show) references transcript::chatconverters.mediaSummary (skip)',
    )
  })

  it('rejects missing or broken codeRef / chatRef links on show/process decisions', () => {
    const table = structuredClone(TABLES.claude)
    table.definitions['reader::user'] = {
      action: 'show',
      reason: 'rendered',
      codeRef: 'server/src/does-not-exist.ts',
      chatRef: 'webview/src/does-not-exist.tsx',
      fields: {},
    }
    expect(auditDecisionTable(SNAPSHOT.engines.claude, table, { repoRoot: BRIDGE_ROOT })).toContain(
      'broken codeRef on claude/reader::user: server/src/does-not-exist.ts',
    )
    expect(auditDecisionTable(SNAPSHOT.engines.claude, table, { repoRoot: BRIDGE_ROOT })).toContain(
      'broken chatRef on claude/reader::user: webview/src/does-not-exist.tsx',
    )
  })
})

describe('unified native journal writer audit (Claude, Codex, Antigravity)', () => {
  it('verifies all three native transfer writers emit only valid current fields and all required fields', async () => {
    const items = canonicalTransferItems()

    // 1. Claude native JSONL writer (envelope/message/usage schema derived from snapshot)
    const claudeOut = claudeRecords(items, {
      sessionId: '00000000-0000-4000-8000-000000000001',
      cwd: '/work/project',
      version: SNAPSHOT.engines.claude.version,
      gitBranch: 'main',
      entrypoint: 'cli',
      model: 'claude-sonnet-4-6',
      parent: null,
    })
    expect(auditClaudeWrittenRecords(SNAPSHOT.engines.claude, claudeOut)).toEqual([])

    // 2. Codex native ResponseItem writer (variants & required fields derived from snapshot)
    const codexOut = codexItems(items, undefined, true)
    expect(auditCodexWrittenItems(SNAPSHOT.engines.codex, codexOut)).toEqual([])

    // 3. Antigravity native SQLite protobuf writer (tables, columns, step map & required fields from snapshot/decisions)
    expect(derivedStepPayloadMap(SNAPSHOT.engines.antigravity).get(14)).toBe('user_input')
    expect(derivedStepPayloadMap(SNAPSHOT.engines.antigravity).get(15)).toBe('planner_response')
    expect(derivedStepPayloadMap(SNAPSHOT.engines.antigravity).get(38)).toBe('mcp_tool')

    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'native-coverage-agy-'))
    vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tempHome)
    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: null, settingsDir: tempHome },
      items,
      { conversationId: 'canonical', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('Antigravity seed failed')
    expect(
      auditAntigravityWrittenDb(
        SNAPSHOT.engines.antigravity,
        antigravityDatabase(seeded.nativeId)!,
        TABLES.antigravity,
      ),
    ).toEqual([])
  }, 60_000)

  it('handles packed repeated protobuf fields (wire type 2) without false positives and validates unpacked enum values', () => {
    // Valid packed repeated enum: Media.content_layers (#17, wire 2: tag 0x8a 0x01, values [1, 2])
    const validEnumErrs: string[] = []
    checkProtoMessage(
      SNAPSHOT.engines.antigravity,
      'exa.codeium_common_pb.Media',
      Buffer.from([0x8a, 0x01, 0x02, 0x01, 0x02]),
      'packed-ok',
      validEnumErrs,
    )
    expect(validEnumErrs).toEqual([])

    // Invalid enum value 999 (0xe7 0x07) inside packed repeated enum field
    const badEnumErrs: string[] = []
    checkProtoMessage(
      SNAPSHOT.engines.antigravity,
      'exa.codeium_common_pb.Media',
      Buffer.from([0x8a, 0x01, 0x03, 0x01, 0xe7, 0x07]),
      'packed-bad-enum',
      badEnumErrs,
    )
    expect(badEnumErrs).toContain(
      'packed-bad-enum.content_layers: unknown/deprecated enum exa.codeium_common_pb.VideoContentLayer=999',
    )

    // Valid packed repeated uint32: ActionSpec.parent_step_indices (#3, wire 2: tag 0x1a, values [1, 2, 3])
    const validIntErrs: string[] = []
    checkProtoMessage(
      SNAPSHOT.engines.antigravity,
      'exa.cortex_pb.ActionSpec',
      Buffer.from([0x1a, 0x03, 0x01, 0x02, 0x03]),
      'packed-uint32',
      validIntErrs,
    )
    expect(validIntErrs).toEqual([])
  })

  it('rejects unknown/deprecated writer fields and missing required fields for every engine', async () => {
    const items = canonicalTransferItems()
    const agyRequired = derivedProtoRequiredFields(SNAPSHOT.engines.antigravity, TABLES.antigravity)

    // Claude: unknown field + missing required field
    const badClaude = claudeRecords(items, {
      sessionId: '00000000-0000-4000-8000-000000000002',
      cwd: '/work',
      model: 'claude-sonnet-4-6',
      parent: null,
    })
    ;(badClaude[0] as unknown as Record<string, unknown>)['inventedField'] = true
    delete (badClaude[0] as unknown as Record<string, unknown>)['sessionId']
    const claudeErrs = auditClaudeWrittenRecords(SNAPSHOT.engines.claude, badClaude)
    expect(claudeErrs.some((e) => e.includes("unknown field 'inventedField'"))).toBe(true)
    expect(claudeErrs.some((e) => e.includes("missing required field 'sessionId'"))).toBe(true)

    // Codex: unknown field + missing required field
    const badCodex = codexItems(items, undefined, true)
    ;(badCodex[0] as unknown as Record<string, unknown>)['invented_codex_field'] = 1
    delete (badCodex[0] as unknown as Record<string, unknown>)['role']
    const codexErrs = auditCodexWrittenItems(SNAPSHOT.engines.codex, badCodex)
    expect(codexErrs.some((e) => e.includes("unknown field 'invented_codex_field'"))).toBe(true)
    expect(codexErrs.some((e) => e.includes("missing required field 'role'"))).toBe(true)

    // Antigravity: deprecated field (query=1 on CortexStepUserInput) + unknown field + missing required field
    const protoErrs: string[] = []
    checkProtoMessage(
      SNAPSHOT.engines.antigravity,
      'exa.cortex_pb.CortexStepUserInput',
      Buffer.from([10, 1, 120]),
      'deprecated',
      protoErrs,
      agyRequired,
    )
    expect(protoErrs.some((e) => e.includes('deprecated protobuf field'))).toBe(true)
    expect(
      protoErrs.some((e) => e.includes('missing required field exa.cortex_pb.CortexStepUserInput.user_response')),
    ).toBe(true)

    const unknownProtoErrs: string[] = []
    checkProtoMessage(
      SNAPSHOT.engines.antigravity,
      'exa.cortex_pb.CortexStepUserInput',
      Buffer.from([248, 127, 1]),
      'unknown',
      unknownProtoErrs,
      agyRequired,
    )
    expect(unknownProtoErrs.some((e) => e.includes('unknown protobuf field'))).toBe(true)

    // Unexpected non-native table in Antigravity SQLite DB
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'native-coverage-agy-bad-'))
    vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tempHome)
    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: null, settingsDir: tempHome },
      items,
      { conversationId: 'bad-table', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('Antigravity seed failed')
    const dbPath = antigravityDatabase(seeded.nativeId)!
    const db = new Database(dbPath)
    db.exec('CREATE TABLE bogus_custom_table (x integer)')
    db.close()
    expect(auditAntigravityWrittenDb(SNAPSHOT.engines.antigravity, dbPath, TABLES.antigravity)).toContain(
      "antigravity: unexpected SQLite table 'bogus_custom_table'",
    )
  }, 60_000)
})
