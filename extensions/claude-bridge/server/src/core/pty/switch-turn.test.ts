import type { ServerMessage } from '@kamin/bridge-contracts/mcp-protocol'
import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import type { EngineDriver } from './engine-driver'
import { forgetSwitchTurn, observeSwitchTurn, settleSwitchTurn } from './switch-turn'
import { freezeShown, readShown, shownText } from './switch-shown'

const dirs: string[] = []
afterEach(() => {
  vi.useRealTimers()
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('switching an active turn', () => {
  it('extends a failed cut by newly delivered text, while ignoring newer retry snapshots', () => {
    const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-retry-'))
    dirs.push(dir)
    const session = { settingsDir: dir } as PtySession
    const entry = (text: string) => ({ type: 'assistant' as const, uuid: 'a', message: { id: 'a', content: text } })
    const snapshot = { turnId: 'turn', entries: [entry('first')] }
    freezeShown(session, snapshot)
    const delivered = readShown([entry('first and actually delivered')])
    const result = freezeShown(session, { ...snapshot, entries: [entry('untrusted future snapshot')] }, delivered)
    expect(shownText(result.get('a')!)).toBe('first and actually delivered')
    expect(shownText(freezeShown(session, snapshot).get('a')!)).toBe('first and actually delivered')
  })
  for (const from of ['claude', 'codex', 'antigravity']) {
    for (const to of ['claude', 'codex', 'antigravity'].filter((engine) => engine !== from)) {
      for (const point of ['before-first', 'middle', 'after-last', 'tool']) {
        it(`${from} -> ${to}: freezes the feed at ${point}, including restart/retry`, async () => {
          vi.useFakeTimers()
          const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-feed-'))
          dirs.push(dir)
          const session = { id: `${from}-${to}-${point}`, settingsDir: dir } as PtySession
          let seed = 17
          for (let trial = 0; trial < 12; trial++) {
            seed = (seed * 48271) % 2147483647
            const text = point === 'before-first' ? '' : 'generated answer '.repeat(20).slice(0, 1 + (seed % 339))
            const snapshot = {
              turnId: `user-${trial}`,
              entries: [
                {
                  type: 'assistant',
                  uuid: `shown-${trial}`,
                  message: {
                    id: `answer-${trial}`,
                    content: [
                      { type: 'text', text },
                      ...(point === 'tool' ? [{ type: 'tool_use', id: 'read', name: 'Read', input: {} }] : []),
                    ],
                  },
                },
              ],
            }
            let working = true
            const driver = {
              switchTurn: {
                working: () => working,
                interrupt: () => {
                  observeSwitchTurn({ type: 'session:activity', sessionId: session.id, isWorking: false })
                  observeSwitchTurn({ type: 'session:activity', sessionId: session.id, isWorking: true })
                  working = false
                },
              },
            } as unknown as EngineDriver
            const pending = settleSwitchTurn(session, driver, null, snapshot)
            await vi.advanceTimersByTimeAsync(2500)
            const result = await pending
            expect(result.entries.flatMap((e) => (Array.isArray(e.message?.content) ? e.message.content : []))).toEqual(
              text ? [{ type: 'text', text }] : [],
            )
            expect(result.entries.every((e) => e.interruptedByUser)).toBe(true)
            forgetSwitchTurn(session.id)
            const retry = await settleSwitchTurn(session, driver, null, {
              ...snapshot,
              entries: [
                {
                  ...snapshot.entries[0],
                  message: {
                    id: `answer-${trial}`,
                    content: [{ type: 'text', text: text + ' later' }],
                  },
                },
              ],
            })
            expect(retry.entries).toEqual(result.entries)
          }
        })
      }
    }
  }

  for (const engine of ['claude', 'codex', 'antigravity', 'test-driver']) {
    for (const recorded of [true, false]) {
      for (const timeout of [true, false]) {
        it(`${engine}: native partial=${recorded}, native end timeout=${timeout}`, async () => {
          vi.useFakeTimers()
          const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-turn-'))
          dirs.push(dir)
          const file = path.join(dir, 'native.jsonl')
          fs.writeFileSync(file, '')
          const session = { id: `${engine}-${recorded}-${timeout}` } as PtySession
          let working = true
          const interrupt = vi.fn(() => {
            if (recorded)
              fs.appendFileSync(
                file,
                JSON.stringify({
                  type: 'assistant',
                  uuid: 'native',
                  message: {
                    id: 'message',
                    content: [{ type: 'text', text: 'Already shown: начало ответа' }],
                  },
                }) + '\n',
              )
            working = timeout
          })
          const driver = { switchTurn: { working: () => working, interrupt } } as unknown as EngineDriver
          observeSwitchTurn({ type: 'session:activity', sessionId: session.id, isWorking: true })
          observeSwitchTurn({
            type: 'streaming:entry',
            sessionId: session.id,
            entry: {
              type: 'assistant',
              uuid: 'stream',
              message: {
                id: 'message',
                role: 'assistant',
                content: [
                  { type: 'text', text: 'Already shown: ' },
                  { type: 'thinking', thinking: 'private reasoning' },
                ],
              },
            },
          })
          observeSwitchTurn({
            type: 'streaming:delta',
            sessionId: session.id,
            msgId: 'message',
            blockIdx: 0,
            kind: 'text',
            appendText: 'начало ответа',
          })
          const pending = settleSwitchTurn(session, driver, file)
          await vi.advanceTimersByTimeAsync(2500)
          const result = await pending
          expect(interrupt).toHaveBeenCalledTimes(1)
          expect(result.timedOut).toBe(timeout)
          expect(result.entries).toHaveLength(recorded ? 0 : 1)
          if (!recorded) {
            expect(result.entries[0]?.interruptedByUser).toBe(true)
            expect(result.entries[0]?.message?.content).toEqual([
              { type: 'text', text: 'Already shown: начало ответа' },
            ])
            // A failed engine start and retry cannot duplicate the preserved fragment.
            const retry = settleSwitchTurn(session, driver, file)
            await vi.advanceTimersByTimeAsync(2500)
            expect((await retry).entries.map((entry) => entry.uuid)).toEqual(result.entries.map((entry) => entry.uuid))
          }
          forgetSwitchTurn(session.id)
        })
      }
    }
  }

  it('bounds an unresponsive interrupt and never interrupts an idle driver', async () => {
    vi.useFakeTimers()
    const session = { id: 'unresponsive' } as PtySession
    const interrupt = vi.fn(() => new Promise<void>(() => {}))
    const driver = { switchTurn: { working: () => true, interrupt } } as unknown as EngineDriver
    const pending = settleSwitchTurn(session, driver, null)
    await vi.advanceTimersByTimeAsync(2500)
    expect((await pending).timedOut).toBe(true)
    const idle = { switchTurn: { working: () => false, interrupt } } as unknown as EngineDriver
    expect(await settleSwitchTurn(session, idle, null)).toEqual({ entries: [], timedOut: false })
    expect(interrupt).toHaveBeenCalledTimes(1)
  })

  it('preserves only the missing suffix, across tool results and repeated client delivery', async () => {
    const dir = testDirectorySync(path.join(os.tmpdir(), 'switch-turn-'))
    dirs.push(dir)
    const file = path.join(dir, 'native.jsonl')
    fs.writeFileSync(
      file,
      [
        { type: 'user', message: { content: 'real question' } },
        { type: 'assistant', message: { id: 'answer', content: [{ type: 'text', text: 'prefix' }] } },
        {
          type: 'user',
          message: {
            content: [
              { type: 'tool_result', tool_use_id: 'read', content: 'result' },
              { type: 'text', text: 'tool annotation' },
            ],
          },
        },
        { type: 'user', message: { content: '[Request interrupted by user]' } },
      ]
        .map((entry) => JSON.stringify(entry))
        .join('\n') + '\n',
    )
    const session = { id: 'suffix' } as PtySession
    const driver = { switchTurn: { working: () => false, interrupt: vi.fn() } } as unknown as EngineDriver
    observeSwitchTurn({
      type: 'streaming:entry',
      sessionId: session.id,
      entry: {
        type: 'assistant',
        uuid: 'shown',
        message: { id: 'answer', content: [{ type: 'text', text: 'prefix' }] },
      },
    })
    const delta = {
      type: 'streaming:delta',
      sessionId: session.id,
      msgId: 'answer',
      blockIdx: 0,
      kind: 'text',
      appendText: ' suffix',
    } satisfies ServerMessage
    observeSwitchTurn(delta)
    observeSwitchTurn(delta)
    expect((await settleSwitchTurn(session, driver, file)).entries[0]?.message?.content).toEqual([
      { type: 'text', text: ' suffix' },
    ])
    forgetSwitchTurn(session.id)
  })
})
