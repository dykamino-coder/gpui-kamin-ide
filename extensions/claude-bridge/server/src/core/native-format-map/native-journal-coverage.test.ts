// Single unified native-journal coverage and writer verification test across
// Claude, Codex/ChatGPT and Antigravity. Fails when any captured native record
// type or field lacks an explicit Bridge decision, when an obsolete entry stays
// in a decision table, or when any transfer writer emits unknown/deprecated
// fields or omits required native fields.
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
import {
  auditAntigravityWrittenDb,
  auditClaudeWrittenRecords,
  auditCodexWrittenItems,
  canonicalTransferItems,
  checkProtoMessage,
} from './writer-audit.js'
import { engines, type Engine, type Snapshot } from './model.js'
import { claudeRecords } from '../pty/claude-journal.js'
import { codexItems } from '../pty/codex-continuation.js'
import { antigravityContinuation, antigravityDatabase } from '../pty/antigravity-journal.js'
import type { LogItem } from '../conversation/unified-log.js'

vi.mock('../conversation/media', () => ({ nativeMedia: async (items: readonly LogItem[]) => items }))

const HERE = path.dirname(fileURLToPath(import.meta.url))
const SERVER_ROOT = path.resolve(HERE, '../../..')
const BRIDGE_ROOT = path.resolve(SERVER_ROOT, '..')
const SNAPSHOT = JSON.parse(fs.readFileSync(path.join(HERE, 'data/managed-cli.json'), 'utf8')) as Snapshot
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

  it('assigns an explicit, ref-verified Bridge decision to every definition and field of all three engines', () => {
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

  it.each(engines)('fails immediately when %s gains an uncovered field or definition or keeps an obsolete one', (engine) => {
    const capture = structuredClone(SNAPSHOT.engines[engine])
    const table = structuredClone(TABLES[engine])
    const firstWithFields = Object.entries(capture.definitions).find(([, def]) => Object.keys(def.fields).length > 0)![0]

    // 1. New field in captured format without a decision
    capture.definitions[firstWithFields]!.fields['__newly_added_field__'] = { signature: 'string', refs: [] }
    expect(auditDecisionTable(capture, table)).toContain(`uncovered field: ${engine}/${firstWithFields}.__newly_added_field__`)

    // 2. New record/definition in captured format without a decision
    capture.definitions['__newly_added_record__'] = {
      id: '__newly_added_record__',
      kind: 'record',
      fields: {},
      signature: 'record',
      source: 'test',
      evidence: 'code',
    }
    expect(auditDecisionTable(capture, table)).toContain(`uncovered definition: ${engine}/__newly_added_record__`)

    // 3. Obsolete field / obsolete definition still present in decision table
    const cleanCapture = SNAPSHOT.engines[engine]
    table.definitions[firstWithFields]!.fields['__obsolete_field__'] = { action: 'skip', reason: 'stale' }
    table.definitions['__obsolete_record__'] = { action: 'skip', reason: 'stale', fields: {} }
    const obsoleteProblems = auditDecisionTable(cleanCapture, table)
    expect(obsoleteProblems).toContain(`obsolete field: ${engine}/${firstWithFields}.__obsolete_field__`)
    expect(obsoleteProblems).toContain(`obsolete definition: ${engine}/__obsolete_record__`)
  })

  it('rejects a show decision missing chatRef or referencing a nonexistent file', () => {
    const table = structuredClone(TABLES.claude)
    table.definitions['reader::user']!.chatRef = ''
    expect(auditDecisionTable(SNAPSHOT.engines.claude, table, { repoRoot: BRIDGE_ROOT })).toContain(
      'missing chatRef on claude/reader::user',
    )
    table.definitions['reader::user']!.chatRef = 'webview/src/does-not-exist.tsx:Nope'
    expect(auditDecisionTable(SNAPSHOT.engines.claude, table, { repoRoot: BRIDGE_ROOT })).toContain(
      'broken chatRef on claude/reader::user: webview/src/does-not-exist.tsx',
    )
  })
})

describe('unified native journal writer audit (Claude, Codex, Antigravity)', () => {
  it('verifies all three native transfer writers emit only valid current fields and all required fields', async () => {
    const items = canonicalTransferItems()

    // 1. Claude native JSONL writer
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

    // 2. Codex native ResponseItem writer (thread/inject_items)
    const codexOut = codexItems(items, undefined, true)
    expect(auditCodexWrittenItems(SNAPSHOT.engines.codex, codexOut)).toEqual([])

    // 3. Antigravity native SQLite protobuf writer
    tempHome = fs.mkdtempSync(path.join(os.tmpdir(), 'native-coverage-agy-'))
    vi.stubEnv('BRIDGE_ANTIGRAVITY_HOME', tempHome)
    const seeded = await antigravityContinuation.seed!(
      { engine: 'antigravity', model: null, settingsDir: tempHome },
      items,
      { conversationId: 'canonical', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('Antigravity seed failed')
    expect(auditAntigravityWrittenDb(SNAPSHOT.engines.antigravity, antigravityDatabase(seeded.nativeId)!)).toEqual([])
  }, 60_000)

  it('rejects unknown/deprecated writer fields and missing required fields for every engine', async () => {
    const items = canonicalTransferItems()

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
    checkProtoMessage(SNAPSHOT.engines.antigravity, 'exa.cortex_pb.CortexStepUserInput', Buffer.from([10, 1, 120]), 'deprecated', protoErrs)
    expect(protoErrs.some((e) => e.includes('deprecated protobuf field'))).toBe(true)
    expect(protoErrs.some((e) => e.includes('missing required field exa.cortex_pb.CortexStepUserInput.user_response'))).toBe(true)

    const unknownProtoErrs: string[] = []
    checkProtoMessage(SNAPSHOT.engines.antigravity, 'exa.cortex_pb.CortexStepUserInput', Buffer.from([248, 127, 1]), 'unknown', unknownProtoErrs)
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
    expect(auditAntigravityWrittenDb(SNAPSHOT.engines.antigravity, dbPath)).toContain(
      "antigravity: unexpected SQLite table 'bogus_custom_table'",
    )
  }, 60_000)
})
