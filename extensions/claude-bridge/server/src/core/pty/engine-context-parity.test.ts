import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEngineId } from '../../shared/agent-events'
import type { JsonlEntry } from '../../shared/jsonl-types'
import { buildHandoff } from '../engine/handoff'
import { portableTurns } from '../conversation/portable-turns'
import { UnifiedLog, readLogEntries } from '../conversation/unified-log'
import { getUserSyncDir } from '../sync/storage'
import {
  applyBasePromptUpdate,
  forgetInstructionsUpdate,
  noteSyncedInstructionsUpdated,
  peekInstructionNote,
  recordInitialSyncedInstructions,
} from './instruction-note'
import { sessionContextFor, startedContext } from './session-codex'
import { engineSwitchLaunchContext } from './session-core'
import { sessionInstructions } from './session-instructions'
import { buildSystemPrompt } from './system-prompt'
import type { PtySession, SessionConfig } from './types'

let tmp = ''
let prevDataDir: string | undefined

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-parity-'))
  prevDataDir = process.env.CLAUDE_BRIDGE_DATA_DIR
  process.env.CLAUDE_BRIDGE_DATA_DIR = path.join(tmp, 'data')
})

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.CLAUDE_BRIDGE_DATA_DIR
  else process.env.CLAUDE_BRIDGE_DATA_DIR = prevDataDir
  fs.rmSync(tmp, { recursive: true, force: true })
})

describe('engine context parity: Base Prompt & user instructions across Claude, ChatGPT, Antigravity', () => {
  it('delivers initial Base Prompt and synced user instructions identically to all 3 engines', () => {
    const bearerHash = 'a1b2c3d4e5f60718'
    const userDir = getUserSyncDir(bearerHash)
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'SYNCED-RULE-ALPHA', 'utf8')

    const cfg: SessionConfig = { cwd: '/work/proj', basePrompt: 'BASE-RULE-ONE', bearerHash }
    const claudePrompt = buildSystemPrompt(cfg.cwd, cfg.basePrompt)
    const codexInstr = sessionInstructions(cfg, 'codex')
    const agyInstr = sessionInstructions(cfg, 'antigravity')

    expect(claudePrompt).toContain('BASE-RULE-ONE')
    expect(codexInstr).toContain('BASE-RULE-ONE')
    expect(codexInstr).toContain('SYNCED-RULE-ALPHA')
    expect(agyInstr).toContain('BASE-RULE-ONE')
    expect(agyInstr).toContain('SYNCED-RULE-ALPHA')
  })

  it('delivers mid-conversation Base Prompt edits and clears across Claude, ChatGPT, and Antigravity', () => {
    const agyDir = path.join(tmp, 'agy-settings')
    fs.mkdirSync(agyDir, { recursive: true })
    const makeSession = (engine: AgentEngineId, isCodex = false): PtySession =>
      ({
        id: `s-${engine}`,
        engine,
        cwd: '/work/proj',
        settingsDir: engine === 'antigravity' ? agyDir : path.join(tmp, engine),
        agentInput: isCodex ? ({} as PtySession['agentInput']) : undefined,
        launchConfig: { cwd: '/work/proj', basePrompt: 'MARK-V1' },
      }) as unknown as PtySession

    // 1. Claude: live hidden <bridge-context> update on next turn, cleared on accepted(), preserved in launchConfig.
    const claude = makeSession('claude')
    expect(applyBasePromptUpdate(claude, 'MARK-V2')).toBe(true)
    expect(claude.launchConfig?.basePrompt).toBe('MARK-V2')
    expect(peekInstructionNote(claude, '/compact')).toBeNull()
    const claudeNote = peekInstructionNote(claude, 'hello')
    expect(claudeNote?.text).toContain('MARK-V2')
    claudeNote!.accepted()
    expect(peekInstructionNote(claude, 'next')).toBeNull()
    // Engine switch carries the updated Base Prompt forward.
    expect(engineSwitchLaunchContext(claude.launchConfig).basePrompt).toBe('MARK-V2')

    // 2. ChatGPT-Codex: dynamic sessionInstructions hash triggers one-time <bridge_session_context>.
    const codex = makeSession('codex', true)
    const initialCtx = startedContext(sessionInstructions(codex.launchConfig!, 'codex'), 'Model: gpt-5.4')
    expect(applyBasePromptUpdate(codex, 'MARK-V2')).toBe(true)
    const codexDelta = sessionContextFor(
      initialCtx,
      sessionInstructions(codex.launchConfig!, 'codex'),
      'Model: gpt-5.4',
    )
    expect(codexDelta?.text).toContain('MARK-V2')
    expect(
      sessionContextFor(codexDelta!.record, sessionInstructions(codex.launchConfig!, 'codex'), 'Model: gpt-5.4'),
    ).toBeNull()

    // 3. Antigravity: updates GEMINI.md on disk AND queues live hidden <bridge-context> update.
    const agy = makeSession('antigravity')
    expect(applyBasePromptUpdate(agy, 'MARK-V2')).toBe(true)
    expect(fs.readFileSync(path.join(agyDir, 'GEMINI.md'), 'utf8')).toContain('MARK-V2')
    const agyNote = peekInstructionNote(agy, 'hello')
    expect(agyNote?.text).toContain('MARK-V2')
    // Respawn clears pending live note (fresh GEMINI.md already has MARK-V2).
    forgetInstructionsUpdate(agy)
    expect(peekInstructionNote(agy, 'hello')).toBeNull()

    // Clearing Base Prompt propagates cleanly.
    expect(applyBasePromptUpdate(claude, '')).toBe(true)
    expect(peekInstructionNote(claude, 'hello')?.text).toContain('cleared')
  })

  it('delivers mid-conversation synced CLAUDE.md updates to Claude, ChatGPT, and Antigravity', () => {
    const bearerHash = 'f1e2d3c4b5a69788'
    const userDir = getUserSyncDir(bearerHash)
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'SYNC-V1', 'utf8')

    const claude = {
      id: 's-claude',
      engine: 'claude',
      cwd: '/work',
      bearerHash,
      launchConfig: { cwd: '/work', bearerHash },
    } as unknown as PtySession
    recordInitialSyncedInstructions(claude)
    expect(noteSyncedInstructionsUpdated(claude)).toBe(false)

    const codexInitial = startedContext(sessionInstructions({ cwd: '/work', bearerHash }, 'codex'), 'Model: gpt-5.4')

    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'SYNC-V2', 'utf8')
    expect(noteSyncedInstructionsUpdated(claude)).toBe(true)
    expect(peekInstructionNote(claude, 'hi')?.text).toContain('SYNC-V2')

    const codexDelta = sessionContextFor(
      codexInitial,
      sessionInstructions({ cwd: '/work', bearerHash }, 'codex'),
      'Model: gpt-5.4',
    )
    expect(codexDelta?.text).toContain('SYNC-V2')
  })
})

describe('engine switch awareness and metadata attribution without assistant text mutation', () => {
  it('propagates switch transitions across Claude -> Antigravity -> ChatGPT -> Claude with verbatim assistant text', () => {
    const logFile = path.join(tmp, 'unified.jsonl')
    const log = UnifiedLog.of(logFile)
    const push = (entry: JsonlEntry) => log.append([entry])
    push({
      type: 'user',
      uuid: 'u1',
      parentUuid: null,
      sessionId: 'c1',
      timestamp: '2026-12-06T10:00:00Z',
      message: { role: 'user', content: 'Q1' },
    } as JsonlEntry)
    push({
      type: 'assistant',
      uuid: 'a1',
      parentUuid: 'u1',
      sessionId: 'c1',
      timestamp: '2026-12-06T10:01:00Z',
      message: {
        role: 'assistant',
        model: 'claude-opus-4-6',
        content: [{ type: 'text', text: 'Answer from Claude.' }],
      },
    } as JsonlEntry)
    log.appendSwitchMarker(
      {
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
        label: 'gemini-4-neon-high',
        fromEngine: 'claude',
        fromModel: 'claude-opus-4-6',
      },
      'c1',
    )
    push({
      type: 'user',
      uuid: 'u2',
      parentUuid: null,
      sessionId: 'c1',
      timestamp: '2026-12-06T10:02:00Z',
      engine: 'antigravity',
      message: { role: 'user', content: 'Q2' },
    } as JsonlEntry)
    push({
      type: 'assistant',
      uuid: 'a2',
      parentUuid: 'u2',
      sessionId: 'c1',
      timestamp: '2026-12-06T10:03:00Z',
      engine: 'antigravity',
      message: {
        role: 'assistant',
        model: 'gemini-4-neon-high',
        content: [{ type: 'text', text: 'Answer from Gemini.' }],
      },
    } as JsonlEntry)

    const items = readLogEntries(logFile)
    for (const target of ['claude', 'codex', 'antigravity'] as const) {
      const turns = portableTurns(items, target)
      const switchTurn = turns.find(
        (t) => t.meta && typeof t.content === 'string' && t.content.includes('Model switched'),
      )
      expect(switchTurn?.content).toContain('from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)')
      expect(switchTurn?.content).toContain('do not attribute them to yourself')
      // Assistant text stays 100% verbatim (no few-shot `[Engine]` prefix inside text).
      const asstTexts = turns
        .filter((t) => t.role === 'assistant')
        .map((t) => (Array.isArray(t.content) ? t.content.map((b) => ('text' in b ? b.text : '')).join('') : t.content))
      expect(asstTexts).toEqual(['Answer from Claude.', 'Answer from Gemini.'])
    }

    const handoff = buildHandoff(
      items.map((i) => i.entry),
      { conversationId: 'c1', engine: 'antigravity', model: 'gemini-4-neon-high', target: 'codex' },
    )!
    expect(handoff.text).not.toContain('Treat it as your own earlier turns')
    expect(handoff.text).not.toContain('Treat the history below as your own earlier')
    expect(handoff.text).toContain('do not attribute')
    expect(handoff.text).toContain('Assistant [Claude (claude-opus-4-6)]: Answer from Claude.')
    expect(handoff.text).toContain('Assistant [Antigravity (gemini-4-neon-high)]: Answer from Gemini.')
    expect(handoff.text).toContain('Model switched from Claude (claude-opus-4-6) to Antigravity (gemini-4-neon-high)')
  })
})
