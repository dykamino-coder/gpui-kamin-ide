import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { buildHandoff } from '../engine/handoff'
import { contentText, portableTurns } from '../conversation/portable-turns'
import { isSwitchEntry } from '../conversation/switch-record'
import { UnifiedLog } from '../conversation/unified-log'
import { readLogEntries } from '../conversation/log-read'
import { getUserSyncDir } from '../sync/storage'
import {
  applyBasePromptUpdate,
  forgetInstructionsUpdate,
  noteSyncedInstructionsUpdated,
  peekInstructionUpdate,
  recordInitialSyncedInstructions,
  syncedInstructionsBaseline,
} from './instruction-note'
import { claudeDriver } from './claude-driver'
import {
  prepareAntigravityUserConfiguration,
  refreshAntigravityUserConfiguration,
  writeLaunchInstructions,
} from './antigravity-user-config'
import { sessionContextFor, startedContext } from './codex-session-context'
import { engineSwitchLaunchContext } from './session-core'
import { sessionInstructions } from './session-instructions'
import { sleepAction } from './session-ws-policy'
import { buildSystemPrompt } from './system-prompt'
import type { PtySession, SessionConfig } from '../types/pty'

let tmp = ''
let prevDataDir: string | undefined

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'context-parity-'))
  prevDataDir = process.env.BRIDGE_SYNC_BASE
  process.env.BRIDGE_SYNC_BASE = path.join(tmp, 'sync')
})

afterEach(() => {
  if (prevDataDir === undefined) delete process.env.BRIDGE_SYNC_BASE
  else process.env.BRIDGE_SYNC_BASE = prevDataDir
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
    expect(peekInstructionUpdate(claude, '/compact')).toBeNull()
    const claudeNote = peekInstructionUpdate(claude, 'hello')
    expect(claudeNote?.text).toContain('MARK-V2')
    claudeNote!.accepted()
    expect(peekInstructionUpdate(claude, 'next')).toBeNull()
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

    // 3. Antigravity: never mutates published generation GEMINI.md in place;
    // queues live hidden <bridge-context> and updates GEMINI.md only via prepare+apply.
    const bearerHash = '0123456789abcdef'
    fs.mkdirSync(getUserSyncDir(bearerHash), { recursive: true })
    const agy = {
      ...makeSession('antigravity'),
      bearerHash,
      state: 'running',
      launchConfig: { cwd: '/work/proj', basePrompt: 'MARK-V1', bearerHash },
    } as unknown as PtySession
    const gen1 = prepareAntigravityUserConfiguration(agy)
    gen1.apply()
    const geminiLink = path.join(agyDir, 'GEMINI.md')
    const revFile = path.join(agyDir, '.agents', '.bridge-config-revision')
    const gen1Real = fs.realpathSync(geminiLink)
    const gen1Rev = fs.readFileSync(revFile, 'utf8')
    expect(fs.readFileSync(gen1Real, 'utf8')).toContain('MARK-V1')

    expect(applyBasePromptUpdate(agy, 'MARK-V2')).toBe(true)
    // Published generation file and revision stay untouched until next apply().
    expect(fs.realpathSync(geminiLink)).toBe(gen1Real)
    expect(fs.readFileSync(gen1Real, 'utf8')).toContain('MARK-V1')
    expect(fs.readFileSync(gen1Real, 'utf8')).not.toContain('MARK-V2')
    expect(fs.readFileSync(revFile, 'utf8')).toBe(gen1Rev)
    const agyNote = peekInstructionUpdate(agy, 'hello')
    expect(agyNote?.text).toContain('MARK-V2')
    // Neither a launch-time write nor a prepared-but-unapplied generation touches it.
    writeLaunchInstructions(agyDir, agy.launchConfig!)
    const unapplied = prepareAntigravityUserConfiguration(agy)
    expect(fs.realpathSync(geminiLink)).toBe(gen1Real)
    expect(fs.readFileSync(gen1Real, 'utf8')).not.toContain('MARK-V2')
    expect(fs.readFileSync(revFile, 'utf8')).toBe(gen1Rev)
    unapplied.dispose()
    expect(fs.readFileSync(gen1Real, 'utf8')).not.toContain('MARK-V2')

    // Next generation apply publishes a new immutable generation with MARK-V2.
    const gen2 = prepareAntigravityUserConfiguration(agy)
    expect(gen2.apply()).toBe(true)
    const gen2Real = fs.realpathSync(geminiLink)
    expect(gen2Real).not.toBe(gen1Real)
    expect(fs.readFileSync(revFile, 'utf8')).not.toBe(gen1Rev)
    expect(fs.readFileSync(gen2Real, 'utf8')).toContain('MARK-V2')
    // Respawn clears pending live note (fresh GEMINI.md already has MARK-V2).
    forgetInstructionsUpdate(agy)
    expect(peekInstructionUpdate(agy, 'hello')).toBeNull()

    // Clearing Base Prompt propagates cleanly.
    expect(applyBasePromptUpdate(claude, '')).toBe(true)
    expect(peekInstructionUpdate(claude, 'hello')?.text).toContain('cleared')
  })

  it('hibernation and wake apply updated Base Prompt directly without duplicating the hidden note', () => {
    expect(sleepAction('session:update-base-prompt')).toBe('ignore')
    const beforeSleep = {
      id: 's-old',
      engine: 'claude',
      cwd: '/work/proj',
      launchConfig: { cwd: '/work/proj', basePrompt: 'OLD-RULE' },
    } as unknown as PtySession
    expect(applyBasePromptUpdate(beforeSleep, 'WOKEN-RULE')).toBe(true)
    expect(peekInstructionUpdate(beforeSleep, 'hi')?.text).toContain('WOKEN-RULE')

    // Wake creates a brand-new PtySession from `beforeSleep.launchConfig`:
    // its system prompt / GEMINI.md / developerInstructions already hold WOKEN-RULE,
    // and WeakMap holds no stale pending note for the fresh session.
    const woken = {
      id: 's-fresh',
      engine: 'claude',
      cwd: '/work/proj',
      launchConfig: { ...beforeSleep.launchConfig },
    } as unknown as PtySession
    expect(buildSystemPrompt(woken.cwd, woken.launchConfig?.basePrompt)).toContain('WOKEN-RULE')
    expect(sessionInstructions(woken.launchConfig!, 'antigravity')).toContain('WOKEN-RULE')
    expect(sessionInstructions(woken.launchConfig!, 'codex')).toContain('WOKEN-RULE')
    expect(peekInstructionUpdate(woken, 'first message after wake')).toBeNull()
  })

  it('Antigravity: edit -> hibernation -> wake publishes the new instruction through apply, once', () => {
    const bearerHash = '00aa11bb22cc33dd'
    fs.mkdirSync(getUserSyncDir(bearerHash), { recursive: true })
    const settingsDir = path.join(tmp, 'agy-wake')
    const geminiLink = path.join(settingsDir, 'GEMINI.md')
    const revFile = path.join(settingsDir, '.agents', '.bridge-config-revision')
    // First launch: no generation yet, then the launch publishes one (antigravity-launch.ts order).
    const firstConfig = { cwd: '/work/proj', basePrompt: 'RULE-BEFORE-SLEEP', bearerHash }
    fs.mkdirSync(settingsDir, { recursive: true })
    writeLaunchInstructions(settingsDir, firstConfig)
    const awake = {
      id: 's-awake',
      engine: 'antigravity',
      cwd: '/work/proj',
      settingsDir,
      bearerHash,
      state: 'running',
      launchConfig: firstConfig,
    } as unknown as PtySession
    expect(refreshAntigravityUserConfiguration(awake)).toBe(true)
    const gen1Real = fs.realpathSync(geminiLink)
    const gen1Rev = fs.readFileSync(revFile, 'utf8')
    expect(fs.readFileSync(gen1Real, 'utf8')).toContain('RULE-BEFORE-SLEEP')

    // Edit while awake: launchConfig and the one-time hidden note, nothing on disk.
    expect(applyBasePromptUpdate(awake, 'RULE-AFTER-WAKE')).toBe(true)
    expect(peekInstructionUpdate(awake, 'hi')?.text).toContain('RULE-AFTER-WAKE')
    expect(fs.readFileSync(gen1Real, 'utf8')).not.toContain('RULE-AFTER-WAKE')

    // Hibernation keeps launchConfig only (session-ws.ts sleepingChat); the wake
    // launches a new session object in the same directory with that config.
    const wakeConfig = { ...awake.launchConfig! }
    writeLaunchInstructions(settingsDir, wakeConfig)
    // The launch step never writes through the published alias.
    expect(fs.realpathSync(geminiLink)).toBe(gen1Real)
    expect(fs.readFileSync(gen1Real, 'utf8')).toContain('RULE-BEFORE-SLEEP')
    expect(fs.readFileSync(gen1Real, 'utf8')).not.toContain('RULE-AFTER-WAKE')
    expect(fs.readFileSync(revFile, 'utf8')).toBe(gen1Rev)
    const woken = { ...awake, id: 's-woken', state: 'starting', launchConfig: wakeConfig } as unknown as PtySession
    expect(refreshAntigravityUserConfiguration(woken)).toBe(true)
    const gen2Real = fs.realpathSync(geminiLink)
    expect(gen2Real).not.toBe(gen1Real)
    expect(fs.readFileSync(revFile, 'utf8')).not.toBe(gen1Rev)
    // In effect: the woken process reads the new instruction from its generation...
    const woke = fs.readFileSync(gen2Real, 'utf8')
    expect(woke).toContain('RULE-AFTER-WAKE')
    expect(woke).not.toContain('RULE-BEFORE-SLEEP')
    expect(woke.split('RULE-AFTER-WAKE').length - 1).toBe(1)
    // ...and the hidden note does not repeat it: it belonged to the stopped process.
    expect(peekInstructionUpdate(woken, 'first message after wake')).toBeNull()
    // A second wake with the same config publishes nothing new.
    writeLaunchInstructions(settingsDir, wakeConfig)
    expect(refreshAntigravityUserConfiguration({ ...woken, id: 's-again' } as PtySession)).toBe(false)
    expect(fs.realpathSync(geminiLink)).toBe(gen2Real)
  })

  it('Claude and ChatGPT: edit -> hibernation -> wake starts with the new instruction and no note', () => {
    for (const engine of ['claude', 'codex'] as const) {
      const awake = {
        id: `s-${engine}`,
        engine,
        cwd: '/work/proj',
        agentInput: engine === 'codex' ? ({} as PtySession['agentInput']) : undefined,
        launchConfig: { cwd: '/work/proj', basePrompt: 'RULE-OLD' },
      } as unknown as PtySession
      expect(applyBasePromptUpdate(awake, 'RULE-NEW')).toBe(true)
      // Claude carries the edit as a hidden note while awake; Codex recomputes turnContext.
      expect(Boolean(peekInstructionUpdate(awake, 'hi'))).toBe(engine === 'claude')
      const woken = { ...awake, id: `${engine}-woken`, launchConfig: { ...awake.launchConfig! } } as PtySession
      const prompt =
        engine === 'claude'
          ? buildSystemPrompt(woken.cwd, woken.launchConfig?.basePrompt)
          : sessionInstructions(woken.launchConfig!, 'codex')
      expect(prompt).toContain('RULE-NEW')
      expect(prompt).not.toContain('RULE-OLD')
      expect(peekInstructionUpdate(woken, 'first message after wake')).toBeNull()
    }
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
    recordInitialSyncedInstructions(claude, syncedInstructionsBaseline(bearerHash, '/work', 'claude'))
    expect(noteSyncedInstructionsUpdated(claude)).toBe(false)

    const codexInitial = startedContext(sessionInstructions({ cwd: '/work', bearerHash }, 'codex'), 'Model: gpt-5.4')

    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'SYNC-V2', 'utf8')
    expect(noteSyncedInstructionsUpdated(claude)).toBe(true)
    expect(peekInstructionUpdate(claude, 'hi')?.text).toContain('SYNC-V2')

    const codexDelta = sessionContextFor(
      codexInitial,
      sessionInstructions({ cwd: '/work', bearerHash }, 'codex'),
      'Model: gpt-5.4',
    )
    expect(codexDelta?.text).toContain('SYNC-V2')
  })
})

describe('synced instructions note: only a real change after the launch baseline', () => {
  const countNotes = (session: PtySession) => {
    const note = peekInstructionUpdate(session, 'hi')
    return note ? note.text.split('Synced user/project instructions were updated').length - 1 : 0
  }

  it('Antigravity: a generation applied to a running session notes only changed instructions, once', () => {
    const bearerHash = '5a5a5a5a5a5a5a5a'
    const userDir = getUserSyncDir(bearerHash)
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'AGY-SYNC-V1', 'utf8')
    const settingsDir = path.join(tmp, 'agy-synced')
    const config = { cwd: '/work', bearerHash }
    // Launch order (antigravity-launch.ts): baseline, GEMINI.md, generation, session.
    const baseline = syncedInstructionsBaseline(bearerHash, '/work', 'claude')
    fs.mkdirSync(settingsDir, { recursive: true })
    writeLaunchInstructions(settingsDir, config)
    const launchView = { id: 'launch', settingsDir, bearerHash, cwd: '/work', launchConfig: config }
    refreshAntigravityUserConfiguration(launchView as unknown as PtySession)
    const session = {
      id: 's-agy-synced',
      engine: 'antigravity',
      cwd: '/work',
      settingsDir,
      bearerHash,
      state: 'running',
      launchConfig: config,
    } as unknown as PtySession
    recordInitialSyncedInstructions(session, baseline)

    // The generation changes for a reason other than instructions (a new skill).
    fs.mkdirSync(path.join(userDir, 'skills', 'extra'), { recursive: true })
    fs.writeFileSync(path.join(userDir, 'skills', 'extra', 'SKILL.md'), 'EXTRA-SKILL', 'utf8')
    expect(refreshAntigravityUserConfiguration(session)).toBe(true)
    expect(countNotes(session)).toBe(0)

    // The instructions change: the next applied generation queues exactly one note.
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'AGY-SYNC-V2', 'utf8')
    expect(refreshAntigravityUserConfiguration(session)).toBe(true)
    expect(countNotes(session)).toBe(1)
    const note = peekInstructionUpdate(session, 'hi')!
    expect(note.text.split('AGY-SYNC-V2').length - 1).toBe(1)
    note.accepted()
    // Delivered once; a further generation with the same instructions adds none.
    fs.writeFileSync(path.join(userDir, 'skills', 'extra', 'SKILL.md'), 'EXTRA-SKILL-2', 'utf8')
    expect(refreshAntigravityUserConfiguration(session)).toBe(true)
    expect(countNotes(session)).toBe(0)
  })

  it('a session without a launch baseline never reports a change', () => {
    const bearerHash = '6b6b6b6b6b6b6b6b'
    const userDir = getUserSyncDir(bearerHash)
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'UNKNOWN-BASE', 'utf8')
    const settingsDir = path.join(tmp, 'agy-unseeded')
    const session = {
      id: 's-unseeded',
      engine: 'antigravity',
      cwd: '/work',
      settingsDir,
      bearerHash,
      state: 'running',
      launchConfig: { cwd: '/work', bearerHash },
    } as unknown as PtySession
    // First applied generation of a running chat: previously this repeated the
    // whole synced instructions the process already had from GEMINI.md.
    expect(refreshAntigravityUserConfiguration(session)).toBe(true)
    expect(countNotes(session)).toBe(0)
    // From then on the first check is the baseline: a later edit is noted.
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'UNKNOWN-BASE-EDIT', 'utf8')
    expect(noteSyncedInstructionsUpdated(session)).toBe(true)
    expect(countNotes(session)).toBe(1)
  })

  it('Claude after a wake: the idle refresh notes only changed instructions, once', () => {
    const bearerHash = '7c7c7c7c7c7c7c7c'
    const userDir = getUserSyncDir(bearerHash)
    fs.mkdirSync(userDir, { recursive: true })
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'CLAUDE-SYNC-V1', 'utf8')
    const settingsDir = path.join(tmp, 'claude-woken')
    fs.mkdirSync(settingsDir, { recursive: true })
    // The wake is a new launch (createSession -> launchClaude): a new session
    // object seeded with the baseline taken before its files were written.
    const woken = {
      id: 's-claude-woken',
      engine: 'claude',
      cwd: '/work',
      settingsDir,
      bearerHash,
      state: 'running',
      launchConfig: { cwd: '/work', bearerHash },
    } as unknown as PtySession
    recordInitialSyncedInstructions(woken, syncedInstructionsBaseline(bearerHash, '/work', 'claude'))
    const refresh = claudeDriver.userConfiguration!.refresh!
    refresh(woken)
    expect(countNotes(woken)).toBe(0)
    fs.writeFileSync(path.join(userDir, 'CLAUDE.md'), 'CLAUDE-SYNC-V2', 'utf8')
    refresh(woken)
    expect(countNotes(woken)).toBe(1)
    peekInstructionUpdate(woken, 'hi')!.accepted()
    refresh(woken)
    expect(countNotes(woken)).toBe(0)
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

    // The switch note is never given twice: not by the native projection, not by
    // the text handoff, and not when the caller also passes the committed record.
    const occurrences = (text: string) => text.split('Model switched').length - 1
    const marker = items.map((i) => i.entry).find(isSwitchEntry)!
    for (const target of ['claude', 'codex', 'antigravity'] as const) {
      const all = portableTurns(items, target)
        .map((t) => (typeof t.content === 'string' ? t.content : contentText(t.content)))
        .join('\n')
      expect(occurrences(all)).toBe(1)
    }
    expect(occurrences(handoff.text)).toBe(1)
    const withMarker = buildHandoff(
      items.map((i) => i.entry),
      {
        conversationId: 'c1',
        engine: 'antigravity',
        model: 'gemini-4-neon-high',
        target: 'codex',
        switchMarker: marker,
      },
    )!
    expect(occurrences(withMarker.text)).toBe(1)
    // A second switch adds exactly one more note, for that switch only.
    log.appendSwitchMarker(
      {
        engine: 'codex',
        model: 'gpt-5.4',
        label: 'gpt-5.4',
        fromEngine: 'antigravity',
        fromModel: 'gemini-4-neon-high',
      },
      'c1',
    )
    const twoSwitches = readLogEntries(logFile)
    const second = twoSwitches.map((i) => i.entry).filter(isSwitchEntry)[1]!
    const again = buildHandoff(
      twoSwitches.map((i) => i.entry),
      { conversationId: 'c1', engine: 'codex', model: 'gpt-5.4', target: 'claude', switchMarker: second },
    )!
    expect(occurrences(again.text)).toBe(2)
    expect(again.text.split('from Antigravity (gemini-4-neon-high) to ChatGPT (gpt-5.4)').length - 1).toBe(1)

    // Over budget the switch's turn is trimmed to the compact list: passing the
    // read record again still adds no second notice of it.
    const long = (n: number, role: 'user' | 'assistant'): JsonlEntry =>
      ({
        type: role,
        uuid: `long-${role}-${n}`,
        parentUuid: null,
        sessionId: 'c1',
        timestamp: '2026-12-06T11:00:00Z',
        engine: 'codex',
        message: { role, model: 'gpt-5.4', content: [{ type: 'text', text: `turn ${n} ${'x'.repeat(1500)}` }] },
      }) as JsonlEntry
    const trimmed = [
      ...twoSwitches.map((i) => i.entry),
      ...Array.from({ length: 12 }, (_, n) => long(n, n % 2 ? 'assistant' : 'user')),
    ]
    const small = buildHandoff(
      trimmed,
      { conversationId: 'c1', engine: 'codex', model: 'gpt-5.4', target: 'claude', switchMarker: second },
      { budgetBytes: 8000 },
    )!
    expect(small.text).toContain('Earlier engine/model switches:')
    const secondMentions = (text: string) =>
      text.split('Antigravity (gemini-4-neon-high) → ChatGPT (gpt-5.4)').length - 1
    expect(secondMentions(small.text) + (small.text.includes('to ChatGPT (gpt-5.4)') ? 1 : 0)).toBe(1)
  })
})
