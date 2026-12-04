import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentEngineId } from '../../shared/agent-events'
import type { LogItem } from './unified-log'
import {
  deliverNativePortions,
  forgetNativeDelivery,
  NativeDeliveryRefused,
  readNativeDeliveryReceipt,
} from './native-delivery'
import { seedNative } from './continuation'

const dirs: string[] = []
afterEach(() => dirs.splice(0).forEach((dir) => fs.rmSync(dir, { recursive: true, force: true })))
const engines: AgentEngineId[] = ['claude', 'codex', 'antigravity']

function fixture(engine: AgentEngineId, size: number) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'native-portions-'))
  dirs.push(dir)
  const items: LogItem[] = Array.from({ length: size }, (_, index) => ({
    offset: index * 100,
    end: (index + 1) * 100,
    entry: { type: 'user', uuid: `entry-${index}`, message: { role: 'user', content: 'x'.repeat(10) } } as never,
  }))
  return {
    dir,
    items,
    target: { engine, nativeId: 'native', settingsDir: dir, model: 'large' },
    capacity: {
      windowTokens: 120,
      reserveTokens: 20,
      requestInputLimitTokens: null,
      compact: 'command' as const,
      automaticCompaction: 'unproven' as const,
      source: 'catalog' as const,
    },
  }
}

describe.each(engines)('%s capacity admission and durable delivery', (engine) => {
  it('creates the stable native store even when the initial conversation is empty', async () => {
    const f = fixture(engine, 0)
    const log = path.join(f.dir, 'unified.jsonl')
    fs.writeFileSync(log, '')
    let seeds = 0
    const outcome = await seedNative(
      {
        capacity: async () => f.capacity,
        budget: { tokens: 100, estimate: () => 0 },
        seed: async (target, items) => {
          seeds++
          expect(items).toEqual([])
          expect(target.nativeId).toBe(f.target.nativeId)
          return { kind: 'seeded', nativeId: target.nativeId! }
        },
      },
      f.target,
      [],
      { conversationId: 'chat', conversationDir: f.dir, log },
    )
    expect(outcome).toEqual({ kind: 'seeded', nativeId: f.target.nativeId })
    expect(seeds).toBe(1)
  })

  it.each([0.5, 1, 3])(
    'delivers %s windows with acknowledged compaction, progress and no duplicate retry',
    async (factor) => {
      const f = fixture(engine, factor * 10)
      const native = new Set<string>()
      const progress: number[] = []
      let compactions = 0
      const run = () =>
        deliverNativePortions({
          ...f,
          estimate: () => 10,
          write: async (items) => {
            items.forEach((item) => native.add(item.entry.uuid!))
          },
          compact: async () => {
            compactions++
            return { retainedTokens: 10 }
          },
          progress: ({ accepted }) => progress.push(accepted),
        })
      await run()
      expect(native.size).toBe(f.items.length)
      expect(compactions).toBe(factor === 3 ? 3 : 0)
      expect(progress.at(-1)).toBe(f.items.length)
      await run()
      expect(native.size).toBe(f.items.length)
      expect(compactions).toBe(factor === 3 ? 3 : 0)
    },
  )

  it('accounts for existing context and a smaller selected model before any write', async () => {
    const f = fixture(engine, 5)
    let writes = 0
    await expect(
      deliverNativePortions({
        ...f,
        capacity: { ...f.capacity, windowTokens: 60, compact: 'unsupported' },
        existing: { to: 0, tokensSince: () => 30 },
        estimate: () => 10,
        write: async () => {
          writes++
        },
      }),
    ).rejects.toThrow(NativeDeliveryRefused)
    expect(writes).toBe(0)
  })

  it('persists each accepted portion and resumes after a failed write', async () => {
    const f = fixture(engine, 21)
    const writes: string[][] = []
    let fail = true
    const run = () =>
      deliverNativePortions({
        ...f,
        estimate: () => 10,
        compact: async () => ({ retainedTokens: 10 }),
        write: async (items) => {
          if (writes.length && fail) {
            fail = false
            throw new Error('disconnected')
          }
          writes.push(items.map((item) => item.entry.uuid!))
        },
      })
    await expect(run()).rejects.toThrow('disconnected')
    await run()
    expect(writes.flat()).toEqual(f.items.map((item) => item.entry.uuid))
  })

  it('rechecks an empty delta against a smaller model without recounting old history', async () => {
    const f = fixture(engine, 8)
    const write = async () => {}
    await deliverNativePortions({ ...f, existing: { to: 800, tokensSince: () => 0 }, estimate: () => 10, write })
    const empty = {
      ...f,
      items: [],
      existing: {
        to: 800,
        tokensSince: (from: number) => {
          expect(from).toBe(800)
          return 0
        },
      },
      estimate: () => 10,
      write,
      capacity: { ...f.capacity, windowTokens: 60 },
    }
    await expect(deliverNativePortions(empty)).rejects.toThrow('acknowledged native compaction is unavailable')
    await deliverNativePortions({ ...empty, compact: async () => ({ retainedTokens: 20 }) })
    expect(readNativeDeliveryReceipt(f.dir, f.target)?.contextTokens).toBe(20)
  })

  it('replays all portions after the native store and its receipt are discarded', async () => {
    const f = fixture(engine, 5)
    const writes: string[][] = []
    const run = () =>
      deliverNativePortions({
        ...f,
        estimate: () => 10,
        write: async (items) => {
          writes.push(items.map((item) => item.entry.uuid!))
        },
      })
    await run()
    await run()
    expect(writes).toHaveLength(1)
    forgetNativeDelivery(f.dir, f.target)
    await run()
    expect(writes).toHaveLength(2)
    expect(writes[1]).toEqual(writes[0])
  })

  it('does not replay a compaction with an ambiguous outcome', async () => {
    const f = fixture(engine, 15)
    let attempts = 0
    const run = () =>
      deliverNativePortions({
        ...f,
        estimate: () => 10,
        write: async () => {},
        compact: async () => {
          attempts++
          throw new Error('receipt lost')
        },
      })
    await expect(run()).rejects.toThrow('receipt lost')
    await expect(run()).rejects.toThrow('unconfirmed compaction')
    expect(attempts).toBe(1)
  })

  it('cancels between portions without advancing unaccepted entries', async () => {
    const f = fixture(engine, 15)
    const abort = new AbortController()
    let written = 0
    await expect(
      deliverNativePortions({
        ...f,
        estimate: () => 10,
        signal: abort.signal,
        compact: async () => ({ retainedTokens: 10 }),
        write: async (items) => {
          written += items.length
          abort.abort()
        },
      }),
    ).rejects.toThrow(/abort/i)
    expect(written).toBe(10)
  })
})

it('never separates a tool call from its result at a portion boundary', async () => {
  const f = fixture('codex', 11)
  f.items[9]!.entry = {
    type: 'assistant',
    uuid: 'call',
    message: { content: [{ type: 'tool_use', id: 'tool', name: 'Read', input: {} }] },
  } as never
  f.items[10]!.entry = {
    type: 'user',
    uuid: 'result',
    message: { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'result' }] },
  } as never
  const portions: string[][] = []
  await deliverNativePortions({
    ...f,
    estimate: () => 10,
    compact: async () => ({ retainedTokens: 10 }),
    write: async (items) => {
      portions.push(items.map((item) => item.entry.uuid!))
    },
  })
  expect(portions).toEqual([f.items.slice(0, 9).map((item) => item.entry.uuid), ['call', 'result']])
})
