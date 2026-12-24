import 'reflect-metadata'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { CliSubmissions, type SubmissionTransport } from './cli-submissions'
import { acknowledgeTurnContext, peekTurnContext, releaseTurnContext } from '../conversation/turn-context'
import { deliverOpened } from '../conversation/switch-delivery'
import { deliverSwitchTail } from '../conversation/switch-tail'
import { unifiedLogPath } from '../conversation/conversation-ref'
import type { SwitchPlan } from '../conversation/switch-types'
import {
  loadManifest,
  saveManifest,
  type ConversationManifest,
  type ConversationSegment,
} from '../conversation/manifest'
import type { ConversationContinuation } from '../conversation/continuation'
import { JsonRpcTimeoutError } from '../codex/jsonrpc'
import type { PtySession } from '../types/pty'

const coordinator = vi.hoisted(() => ({
  activeKind: null as 'user' | 'maintenance' | 'preparation' | null,
  home: '',
}))

vi.mock('node:os', async (actual) => {
  const real = await actual<typeof import('node:os')>()
  return {
    ...real,
    default: { ...real, homedir: () => coordinator.home || real.homedir() },
    homedir: () => coordinator.home || real.homedir(),
  }
})
vi.mock('os', async (actual) => {
  const real = await actual<typeof import('node:os')>()
  return {
    ...real,
    default: { ...real, homedir: () => coordinator.home || real.homedir() },
    homedir: () => coordinator.home || real.homedir(),
  }
})

vi.mock('./session-input-coordinator', () => ({
  getSessionInputSnapshot: () => ({ rawInputDirty: false, activeKind: coordinator.activeKind, queuedSubmissions: 0 }),
  isTerminalResponseInput: () => false,
  sessionInputPanelOpen: () => false,
  sessionInputAllowed: () => true,
  submitCoordinatedText: vi.fn(),
}))
vi.mock('./session-io', () => ({ sendToClient: (ws: any, frame: any) => ws.send(frame) }))

let tempDir: string

function makeManifest(
  dir: string,
  id: string,
  segment: Partial<ConversationSegment> & Pick<ConversationSegment, 'engine' | 'nativeId' | 'settingsDir'>,
): ConversationManifest {
  fs.mkdirSync(dir, { recursive: true })
  const manifest: ConversationManifest = {
    version: 1,
    id,
    dir,
    createdAt: new Date().toISOString(),
    active: 0,
    segments: [
      {
        model: null,
        startedAt: new Date().toISOString(),
        pump: { file: null, pos: 0 },
        ...segment,
      },
    ],
  }
  saveManifest(manifest)
  return manifest
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-reliability-'))
  coordinator.home = tempDir
})

afterEach(() => {
  vi.useRealTimers()
  coordinator.home = ''
  fs.rmSync(tempDir, { recursive: true, force: true })
})

describe('Item 2: turn context bound to submissionId until driver read receipt', () => {
  it('retains pendingContext across terminal acceptance and session loss until read receipt confirms', () => {
    vi.useFakeTimers()
    const convDir = path.join(tempDir, 'conv-turn-ctx')
    const manifest = makeManifest(convDir, 'conv-1', {
      engine: 'antigravity',
      nativeId: 'agy-1',
      settingsDir: path.join(tempDir, 'agy'),
      model: null,
      logStart: 0,
      syncedTo: 0,
      pendingContext: 'HANDOFF HISTORY BLOCK',
      contextBytes: 21,
    })
    const ref = { id: manifest.id, dir: manifest.dir }
    const frames: any[] = []
    const session = {
      id: 's1',
      engine: 'antigravity',
      state: 'running',
      ws: { send: (f: any) => frames.push(f) },
    } as unknown as PtySession

    let acceptFirst: (() => void) | undefined
    const mod: SubmissionTransport = {
      healthy: () => true,
      submit: vi.fn((_text, _fallback, _id, accepted) => {
        acceptFirst = accepted
        return true
      }),
      arm: vi.fn(() => true),
      withdrawSubmission: vi.fn(() => false),
      holdsWhileBusy: true,
    }
    const queue = new CliSubmissions(
      session,
      mod,
      () => false,
      () => false,
    )

    const handoff = peekTurnContext(ref, 'sub-1')
    expect(handoff).toBe('HANDOFF HISTORY BLOCK')
    queue.submit('sub-1', 'continue', 'continue', () => ({
      text: `${handoff}\n\ncontinue`,
      accepted: () => acknowledgeTurnContext(ref, handoff!, 'sub-1'),
    }))

    // Terminal accepted paste+Enter, but no transcript read receipt arrived yet.
    acceptFirst?.()
    // Context MUST still be present on disk until driver confirms read receipt!
    expect(peekTurnContext(ref, 'sub-1')).toBe('HANDOFF HISTORY BLOCK')

    // Session drops before read receipt; retrying sub-1 on a new session gets the exact same context.
    queue.close()
    expect(peekTurnContext(ref, 'sub-1')).toBe('HANDOFF HISTORY BLOCK')

    // Releasing on cancel frees the binding without discarding the context for the next submission.
    releaseTurnContext(ref, 'sub-1')
    expect(peekTurnContext(ref, 'sub-2')).toBe('HANDOFF HISTORY BLOCK')

    // Only explicit driver confirmation clears pendingContext.
    acknowledgeTurnContext(ref, 'HANDOFF HISTORY BLOCK', 'sub-2')
    expect(peekTurnContext(ref, 'sub-2')).toBeNull()
  })

  it.each(['claude', 'codex', 'antigravity'] as const)(
    '%s: next submission after uncertain clears pendingContext so history does not repeat forever',
    (engine) => {
      const convDir = path.join(tempDir, `conv-uncertain-${engine}`)
      const manifest = makeManifest(convDir, `conv-uncertain-${engine}`, {
        engine,
        nativeId: `${engine}-1`,
        settingsDir: path.join(tempDir, engine),
        model: null,
        logStart: 0,
        syncedTo: 0,
        pendingContext: 'HANDOFF HISTORY BLOCK',
      })
      const ref = { id: manifest.id, dir: manifest.dir }

      const session = {
        id: `sess-uncertain-${engine}`,
        engine,
        state: 'running',
        ws: { send: () => {} },
      } as unknown as PtySession
      const mod: SubmissionTransport = {
        healthy: () => true,
        submit: (_text, _fallback, _id, accepted) => {
          accepted?.()
          return true
        },
        arm: () => true,
        withdrawSubmission: () => false,
        holdsWhileBusy: true,
      }
      const queue = new CliSubmissions(
        session,
        mod,
        () => false,
        () => false,
      )

      // Submission A takes pendingContext and ends as `uncertain` (no read receipt).
      queue.submit('sub-a', 'first message', 'first message', () => {
        const handoff = peekTurnContext(ref, 'sub-a')
        return {
          text: handoff ? `${handoff}\n\nfirst message` : 'first message',
          accepted: () => {
            if (handoff) acknowledgeTurnContext(ref, handoff, 'sub-a')
          },
          released: () => releaseTurnContext(ref, 'sub-a'),
        }
      })
      queue.uncertain('sub-a')
      expect(peekTurnContext(ref, 'sub-a')).toBe('HANDOFF HISTORY BLOCK')

      // Even if a restart left pendingContextSubmissionId='sub-a' on disk,
      // submission B (new ID) delivering and confirming the same pendingContext MUST clear it.
      queue.submit('sub-b', 'second message', 'second message', () => {
        const handoff = peekTurnContext(ref, 'sub-b')
        return {
          text: handoff ? `${handoff}\n\nsecond message` : 'second message',
          accepted: () => {
            if (handoff) acknowledgeTurnContext(ref, handoff, 'sub-b')
          },
          released: () => releaseTurnContext(ref, 'sub-b'),
        }
      })
      queue.transcript([
        {
          type: 'user',
          uuid: 'u-b',
          timestamp: new Date().toISOString(),
          message: { role: 'user', content: 'HANDOFF HISTORY BLOCK\n\nsecond message' },
        },
      ])

      // Third message MUST NOT receive pendingContext again.
      expect(peekTurnContext(ref, 'sub-c')).toBeNull()
      queue.close()
    },
  )
})

describe('Item 3: stable cut on fresh tail delivery and retry', () => {
  it('never inserts a new earlier boundary after already-written turns during deliverSwitchTail', async () => {
    const convDir = path.join(tempDir, 'conv-stable-cut')
    const manifest = makeManifest(convDir, 'conv-cut', {
      engine: 'claude',
      nativeId: 'cl-1',
      settingsDir: path.join(tempDir, 'cl'),
      model: null,
      logStart: 0,
      syncedTo: 0,
    })
    const logFile = unifiedLogPath({ id: manifest.id, dir: manifest.dir })
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const row = (uuid: string, text: string) =>
      JSON.stringify({
        type: 'user',
        uuid,
        engine: 'claude',
        sessionId: 'cl-1',
        message: { role: 'user', content: text },
      }) + '\n'
    fs.writeFileSync(logFile, row('u1', 'first turn'))
    const initialEnd = fs.statSync(logFile).size

    const plan: SwitchPlan = {
      ref: { id: manifest.id, dir: manifest.dir },
      existing: true,
      from: manifest.segments[0]!,
      segment: {
        engine: 'codex',
        nativeId: null,
        settingsDir: path.join(tempDir, 'cx'),
        model: null,
        startedAt: new Date().toISOString(),
        pump: { file: null, pos: 0 },
        logStart: 0,
        syncedTo: 0,
        nativeDelivery: { file: logFile, from: 0, to: initialEnd },
      },
      label: 'Codex',
      continuation: { session: 'fresh', delivery: 'native' },
      sessionsDir: tempDir,
    }

    const calls: Array<{ uuids: string[]; earlier?: string }> = []
    const continuation: ConversationContinuation = {
      budget: { tokens: 50, estimate: (c) => (typeof c === 'string' ? c.length : 0) },
      syncOpen: async (_target, items, context) => {
        calls.push({ uuids: items.map((i) => i.entry.uuid!), earlier: context.earlier })
        return { kind: 'delivered' }
      },
    }

    // Initial fresh delivery writes u1 (syncedTo > 0).
    await deliverOpened(plan, continuation, 'cx-new', true)
    expect(calls).toEqual([{ uuids: ['u1'], earlier: undefined }])
    expect(plan.segment.syncedTo).toBe(initialEnd)

    // Source appends a large tail exceeding budget while target is starting.
    fs.appendFileSync(logFile, row('u2', 'x'.repeat(80)) + row('u3', 'y'.repeat(80)))
    await deliverSwitchTail(plan, continuation, 'cx-new', true, true)

    // Tail delivery after already-written turns MUST NOT emit an earlier boundary after u1!
    expect(calls).toHaveLength(2)
    expect(calls[1]!.earlier).toBeUndefined()
    expect(calls[1]!.uuids).toEqual(['u2', 'u3'])
  })

  it('persists syncDelivery on a fresh segment retry when manifest exists', async () => {
    const convDir = path.join(tempDir, 'conv-persist-cut')
    const manifest = makeManifest(convDir, 'conv-persist', {
      engine: 'claude',
      nativeId: 'cl-1',
      settingsDir: path.join(tempDir, 'cl'),
      model: null,
      logStart: 0,
      syncedTo: 0,
    })
    manifest.segments.push({
      engine: 'codex',
      nativeId: 'cx-new',
      settingsDir: path.join(tempDir, 'cx'),
      model: null,
      startedAt: new Date().toISOString(),
      pump: { file: null, pos: 0 },
      logStart: 0,
      syncedTo: 0,
    })
    manifest.active = 1
    saveManifest(manifest)

    const logFile = unifiedLogPath({ id: manifest.id, dir: manifest.dir })
    fs.mkdirSync(path.dirname(logFile), { recursive: true })
    const row = (uuid: string, text: string) =>
      JSON.stringify({
        type: 'user',
        uuid,
        engine: 'claude',
        sessionId: 'cl-1',
        message: { role: 'user', content: text },
      }) + '\n'
    fs.writeFileSync(logFile, row('u1', 'a'.repeat(40)) + row('u2', 'b'.repeat(40)))
    const end = fs.statSync(logFile).size

    const plan: SwitchPlan = {
      ref: { id: manifest.id, dir: manifest.dir },
      existing: true,
      from: manifest.segments[0]!,
      segment: { ...manifest.segments[1]!, nativeDelivery: { file: logFile, from: 0, to: end } },
      label: 'Codex',
      continuation: { session: 'fresh', delivery: 'native' },
      sessionsDir: tempDir,
    }
    const continuation: ConversationContinuation = {
      budget: { tokens: 50, estimate: (c) => (typeof c === 'string' ? c.length : 0) },
      syncOpen: async () => {
        throw new Error('transient write failure')
      },
    }

    await expect(deliverOpened(plan, continuation, 'cx-new', true, true)).rejects.toThrow()
    const reloaded = loadManifest(convDir)!
    expect(reloaded.segments[1]!.syncDelivery).toBeTruthy()
  })
})

describe('Item 4: JsonRpcTimeoutError type check', () => {
  it('constructs timeout error matching 30s RPC timeout', () => {
    const err = new JsonRpcTimeoutError('thread/inject_items', 30_000)
    expect(err.message).toContain('timed out after 30000ms')
  })
})
