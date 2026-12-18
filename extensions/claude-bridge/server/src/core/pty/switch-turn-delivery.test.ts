import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { forgetSwitchTurn, observeSwitchTurn, settleSwitchTurn } from './switch-turn'
import { UnifiedLog, readLogEntries } from '../conversation/unified-log'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})
const driver = { switchTurn: { working: () => false, interrupt: vi.fn() } } as unknown as EngineDriver
const assistant = (text: string) => ({
  type: 'assistant' as const,
  uuid: 'stream-answer',
  timestamp: '2026-01-01T00:00:00.000Z',
  message: { id: 'answer', role: 'assistant' as const, content: [{ type: 'text' as const, text }] },
})

describe('the delivery owner preserves what either client has already seen', () => {
  for (const from of ['claude', 'codex', 'antigravity']) {
    for (const to of ['claude', 'codex', 'antigravity'].filter((engine) => engine !== from)) {
      for (const point of ['before-first', 'middle', 'after-last', 'tool']) {
        it(`${from} -> ${to}: a lagging switching client cannot shrink ${point}`, async () => {
          const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-delivery-'))
          dirs.push(dir)
          const session = { id: `${from}-${to}-${point}-delivery`, settingsDir: dir } as PtySession
          let seed = 31
          for (let trial = 0; trial < 12; trial++) {
            seed = (seed * 48271) % 2147483647
            const shown =
              point === 'before-first' ? '' : '001 A newly generated story. '.repeat(20).slice(0, 1 + (seed % 500))
            const prefix = shown.slice(0, Math.floor(shown.length / 2))
            const entry = {
              type: 'streaming:entry',
              sessionId: session.id,
              entry: assistant(prefix),
            } satisfies ServerMessage
            observeSwitchTurn(entry)
            observeSwitchTurn(entry) // The same broadcast goes to two clients.
            const delta = {
              type: 'streaming:delta',
              sessionId: session.id,
              msgId: 'answer',
              blockIdx: 0,
              kind: 'text',
              appendText: shown.slice(prefix.length),
            } satisfies ServerMessage
            observeSwitchTurn(delta)
            observeSwitchTurn(delta)
            observeSwitchTurn({ type: 'session:activity', sessionId: session.id, isWorking: false })
            observeSwitchTurn({ type: 'session:activity', sessionId: session.id, isWorking: true })
            // A repeated shorter stub and a partial canonical write are not a
            // durable acknowledgement of the full text already delivered.
            observeSwitchTurn({ type: 'streaming:entry', sessionId: session.id, entry: assistant(prefix) })
            observeSwitchTurn({ type: 'jsonl:entries', sessionId: session.id, entries: [assistant(prefix)] })
            const snapshot = { turnId: `user-${trial}`, entries: trial % 2 ? [assistant(prefix)] : [] }
            const result = await settleSwitchTurn(session, driver, null, snapshot)
            expect(result.entries.map((entry) => entry.message?.content)).toEqual(
              shown ? [[{ type: 'text', text: shown }]] : [],
            )
            forgetSwitchTurn(session.id)
            observeSwitchTurn({
              type: 'streaming:entry',
              sessionId: session.id,
              entry: assistant(shown + ' after the cut'),
            })
            // A failed switch may leave the source running. Frames actually
            // delivered after the cut extend its durable recovery; a retry
            // must not discard them merely because its client is behind.
            expect(
              (await settleSwitchTurn(session, driver, null, snapshot)).entries.map((e) => e.message?.content),
            ).toEqual([[{ type: 'text', text: shown + ' after the cut' }]])
            forgetSwitchTurn(session.id)
          }
        })
      }
    }
  }

  it('retires a delivered fragment only after its complete canonical text has reached the feed', async () => {
    const session = { id: 'canonical-ack' } as PtySession
    observeSwitchTurn({ type: 'streaming:entry', sessionId: session.id, entry: assistant('saved answer') })
    observeSwitchTurn({ type: 'jsonl:entries', sessionId: session.id, entries: [assistant('saved answer')] })
    expect((await settleSwitchTurn(session, driver, null, { turnId: 'next-user', entries: [] })).entries).toEqual([])
    forgetSwitchTurn(session.id)
  })
})

describe('cut, native commit and recovery are order independent', () => {
  for (const from of ['claude', 'codex', 'antigravity']) {
    for (const to of ['claude', 'codex', 'antigravity'].filter((engine) => engine !== from)) {
      for (const order of ['native-first', 'recovery-first', 'split-native']) {
        for (const restart of [false, true]) {
          it(`${from} -> ${to}: ${order}, restart=${restart}`, async () => {
            const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-order-'))
            dirs.push(dir)
            const session = { id: `${from}-${to}-${order}`, settingsDir: dir } as PtySession
            const text = '001 Новая строка. 002 Ещё один фрагмент.'
            observeSwitchTurn({ type: 'streaming:entry', sessionId: session.id, entry: assistant(text) })
            // The switching client is behind, and the current engine's native
            // journal does not contain the old engine's already committed row.
            const recovery = (
              await settleSwitchTurn(session, driver, null, {
                turnId: 'user-turn',
                entries: [assistant(text.slice(0, 4))],
              })
            ).entries
            forgetSwitchTurn(session.id)
            const native = { ...assistant(text), uuid: 'native', engine: from }
            const split = Math.floor(text.length / 2)
            const chunk = (uuid: string, value: string) => ({
              ...native,
              uuid,
              message: { ...native.message, content: [{ type: 'text' as const, text: value }] },
            })
            const deliveries =
              order === 'native-first'
                ? [[native], recovery, recovery]
                : order === 'recovery-first'
                  ? [recovery, [native], recovery, [native]]
                  : [[chunk('first', text.slice(0, split))], recovery, [chunk('last', text.slice(split))], recovery]
            const file = path.join(dir, 'unified.jsonl')
            let log = new UnifiedLog(file)
            for (const entries of deliveries) {
              if (restart) log = new UnifiedLog(file)
              log.append(entries as never)
            }
            const rows = readLogEntries(file).map(({ entry }) => entry)
            expect(
              rows
                .map((row) => {
                  const content = row.message?.content
                  return typeof content === 'string'
                    ? content
                    : (content?.map((block) => (block.type === 'text' ? block.text : '')).join('') ?? '')
                })
                .join(''),
            ).toBe(text)
            // Same words from a different provider message are a distinct turn.
            log.append([
              {
                ...assistant(text),
                uuid: 'another-turn',
                message: {
                  ...native.message,
                  id: 'another-provider-message',
                },
              },
            ])
            expect(readLogEntries(file).at(-1)?.entry.message?.id).toBe('another-provider-message')
          })
        }
      }
    }
  }
})
