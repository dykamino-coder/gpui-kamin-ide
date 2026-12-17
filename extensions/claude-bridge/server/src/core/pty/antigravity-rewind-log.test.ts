import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AntigravityRewindLog } from './antigravity-rewind-log'
import { AntigravityNavigation } from './antigravity-navigation'

vi.mock('./antigravity-catalog', async (original) => ({
  ...(await original<object>()),
  lastAntigravityModels: () => [{ id: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' }],
}))

const old = 'ccc16cda-e1a6-43d7-b5b2-1fc161522b24'
const next = 'cb898622-6ba0-4ecc-93f1-58fc13def060'
const foreign = '30af9b66-c0a6-40a8-95d3-85658961ef92'
const stop = 'conversation_manager.go:1219] Stopping conversation stream\n'
const exit = (id = old) => `server.go:1351] Stream goroutine exited for ${id}, sending completion signal\n`
const start = (agent = false) => `conversation_manager.go:836] Starting new conversation (agent=${agent})\n`
const create = (id = next) => `server.go:1269] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)\n`
const stream = (id = next) => `server.go:1287] Starting conversation update stream for ${id}\n`
const sent = (id = next) => `server.go:1901] Sending user message to conversation ${id} (items=1, media=0)\n`
const selected = (id = next) => `conversation_manager.go:1282] Streaming conversation ${id}\n`
const rewind = (id = old, step = 3) =>
  `conversation_manager.go:2215] Rewinding conversation ${id} to step ${step} (conversationOnly=false)\n`
const revert = (id = old, step = 3) => `server.go:2758] Reverted conversation ${id} to step ${step}, reverted URIs:\n`
const roots: string[] = []
const picker = '\x1b[?1049h\x1b[H\x1b[2J> A conversation\r\nKeyboard: ↑↓ Navigate enter Select esc Cancel'
function stamped(text: string, at = Date.now()): string {
  const date = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  const micros = String(Math.round((at % 1000) * 1000)).padStart(6, '0')
  const time = `I${two(date.getMonth() + 1)}${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${micros}    3280 `
  return text.replace(/^(.+)$/gm, `${time}$1`)
}
function fixture(now = () => Date.now()) {
  const dir = testDirectorySync(path.join(os.tmpdir(), 'agy-rewind-log-'))
  roots.push(dir)
  const file = path.join(dir, 'cli-debug.log')
  fs.writeFileSync(file, '')
  return {
    file,
    log: new AntigravityRewindLog(file, now),
    append: (text: string, at?: number) => fs.appendFileSync(file, stamped(text, at)),
    rawAppend: (text: string) => fs.appendFileSync(file, text),
  }
}
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('process-owned rewind provenance', () => {
  it.each([0, 4096])('rejects rewritten prefix with unchanged consumed tail and %s new bytes', async (growth) => {
    const f = fixture()
    f.rawAppend('a'.repeat(4096) + 'z'.repeat(4095) + '\n')
    f.log.arm(old, 'owner')
    const stat = fs.statSync(f.file)
    fs.writeFileSync(f.file, 'b'.repeat(4096) + 'z'.repeat(4095) + '\n' + 'x'.repeat(growth))
    fs.utimesSync(f.file, stat.atime, new Date(stat.mtimeMs + 1000))
    expect(await f.log.poll()).toBeUndefined()
    expect(f.log.caughtUp).toBe(false)
  })
  it('rejects same-size modification even when sampled bytes survive', async () => {
    const f = fixture()
    f.rawAppend('a'.repeat(16384))
    f.log.arm(old, 'owner')
    const stat = fs.statSync(f.file)
    const fd = fs.openSync(f.file, 'r+')
    fs.writeSync(fd, Buffer.from('changed'), 0, 7, 8192)
    fs.closeSync(fd)
    fs.utimesSync(f.file, stat.atime, new Date(stat.mtimeMs + 1000))
    expect(f.log.caughtUp).toBe(false)
  })
  it.each([0, 4096])('rejects same-inode rewrite and regrowth by %s bytes', async (extra) => {
    const f = fixture()
    f.rawAppend('a'.repeat(4095) + '\n')
    f.log.arm(old, 'owner')
    const before = fs.statSync(f.file)
    fs.writeFileSync(f.file, 'b'.repeat(4095 + extra) + '\n')
    expect(fs.statSync(f.file).ino).toBe(before.ino)
    expect(await f.log.poll()).toBeUndefined()
    expect(f.log.caughtUp).toBe(false)
    f.log.arm(old, 'next')
    await f.log.poll()
    expect(f.log.caughtUp).toBe(true)
  })
  it('checks continuity even when caughtUp is queried before poll', async () => {
    const f = fixture()
    f.rawAppend('original\n')
    f.log.arm(old, 'owner')
    fs.writeFileSync(f.file, 'replaced\n')
    expect(f.log.caughtUp).toBe(false)
  })

  it.each([next, null])('first resume without an old UUID: %s', async (target) => {
    const f = fixture()
    const finish = vi.fn()
    const nav = new AntigravityNavigation('resume', (id, from, to) => f.log.arm(from, id, to ?? null), finish)
    try {
      nav.delivered('first-resume', '', target ?? undefined)
      nav.output(
        (target ? '' : picker) +
          '\x1b[?1049l\x1b[H\x1b[2J────────────\r\n> \r\n────────────\r\n? for shortcuts Gemini 4 Neon · low',
      )
      await new Promise((resolve) => setTimeout(resolve, 15))
      f.append(selected() + stream())
      const proof = await f.log.poll()
      expect(proof).toEqual({ requestId: 'first-resume', from: '', to: next })
      expect(f.log.caughtUp).toBe(true)
      nav.confirm(proof!)
      nav.poll('fresh')
      expect(finish).toHaveBeenCalledExactlyOnceWith('first-resume', 'new-conversation', '', next, !target)
    } finally {
      nav.dispose()
    }
  })

  it.each([0, 100])('replacement log with %i extra bytes cannot prove quiescence', async (extra) => {
    const f = fixture()
    const replacement = stamped(selected() + stream())
    f.rawAppend(' '.repeat(replacement.length))
    f.log.arm(old, 'owner', next)
    fs.renameSync(f.file, f.file + '.old')
    fs.writeFileSync(f.file, replacement + ' '.repeat(extra))
    expect(await f.log.poll()).toBeUndefined()
    expect(f.log.caughtUp).toBe(false)
  })
  it.each(['rewind', 'resume'] as const)(
    'preserves microseconds across repeated %s requests through the reader and navigator',
    async (kind) => {
      const base = Date.now()
      let now = base + 0.1
      const f = fixture(() => now)
      const finish = vi.fn()
      const nav = new AntigravityNavigation(
        kind,
        (id, from, target) => f.log.arm(from, id, kind === 'resume' ? target : undefined),
        finish,
      )
      const composer =
        '\x1b[?1049l\x1b[H\x1b[2J────────────\r\n> \r\n────────────\r\n? for shortcuts Gemini 4 Neon · low\x1b[2A\r\x1b[2C'
      const turn = () => new Promise<void>((resolve) => setTimeout(resolve, 15))
      const text = kind === 'rewind' ? rewind() + revert() + stream(old) : selected() + stream()
      try {
        nav.delivered('first', old, kind === 'resume' ? next : undefined)
        nav.output(picker + composer)
        await turn()
        nav.poll('', Date.now() + 5010)
        expect(finish).toHaveBeenCalledExactlyOnceWith('first', 'unchanged', old, old, true)
        f.log.cancel('first')
        now = base + 0.7
        nav.delivered('second', old, kind === 'resume' ? next : undefined)
        nav.output(picker + composer)
        await turn()
        f.append(text, base + 0.4) // late first request, same millisecond
        const late = await f.log.poll()
        expect(late).toBeUndefined()
        if (late) nav.confirm(late)
        nav.poll('', Date.now() + 100)
        expect(finish).toHaveBeenCalledTimes(1)
        f.append(text, base + 0.9)
        const fresh = (await f.log.poll())!
        nav.confirm(fresh)
        nav.poll('fresh')
        expect(finish).toHaveBeenLastCalledWith(
          'second',
          kind === 'rewind' ? 'applied' : 'new-conversation',
          old,
          kind === 'rewind' ? old : next,
          true,
        )
      } finally {
        nav.dispose()
      }
    },
  )
  it.each([
    { name: 'current point, no journal append', text: rewind() + revert() + stream(old), accepted: true },
    { name: 'completion before stream', text: rewind() + revert(), accepted: false },
    { name: 'stream without completion', text: rewind() + stream(old), accepted: false },
    { name: 'completion without request', text: revert() + stream(old), accepted: false },
    { name: 'foreign request', text: rewind(foreign) + revert() + stream(old), accepted: false },
    { name: 'foreign completion', text: rewind() + revert(foreign) + stream(old), accepted: false },
    { name: 'foreign stream', text: rewind() + revert() + stream(foreign) + stream(old), accepted: false },
    { name: 'different step', text: rewind() + revert(old, 4) + stream(old), accepted: false },
    { name: 'stopped before stream', text: rewind() + revert() + stop + stream(old), accepted: false },
  ])('same-root revert: $name', async ({ text, accepted }) => {
    const f = fixture()
    f.log.arm(old)
    f.append(text)
    expect(await f.log.poll()).toEqual(accepted ? { requestId: old, from: old, to: old } : undefined)
  })

  it.each([
    { name: 'root fork', text: start() + create() + stream(), accepted: true },
    { name: 'foreign stream UUID', text: start() + create() + stream(foreign), accepted: false },
    { name: 'child agent', text: start(true) + create() + stream(), accepted: false },
    { name: 'unconfirmed stop', text: start() + create() + stream(), accepted: false },
    { name: 'no root creation', text: create() + stream(), accepted: false },
    { name: 'current conversation', text: start() + create(old) + stream(old), accepted: false },
    { name: 'created only', text: start() + create(), accepted: false },
    { name: 'child interleaved', text: start() + start(true) + create() + stream(), accepted: false },
  ])('$name', async ({ text, accepted }) => {
    const f = fixture()
    f.log.arm(old)
    if (text !== start() + create() + stream() || accepted) {
      f.append(stop + exit())
      await f.log.poll()
      expect(f.log.rootExited).toBe(true)
    }
    f.append(text + sent())
    expect(await f.log.poll()).toEqual(accepted ? { requestId: old, from: old, to: next } : undefined)
  })

  it.each(['unarmed', 'before confirmation', 'cancelled', 'other process'])(
    'rejects a matching sequence %s',
    async (scope) => {
      const f = fixture()
      const text = stop + start() + create() + stream()
      if (scope === 'before confirmation') f.append(text)
      if (scope !== 'unarmed') f.log.arm(old)
      if (scope === 'cancelled') f.log.cancel()
      if (scope === 'other process') fixture().append(text)
      else if (scope !== 'before confirmation') f.append(text)
      expect(await f.log.poll()).toBeUndefined()
    },
  )

  it('preserves split lines and retries publication until acknowledged', async () => {
    const f = fixture()
    f.log.arm(old)
    f.append(stop + exit())
    await f.log.poll()
    const text = stamped(start() + create() + stream() + sent())
    for (const ch of text.slice(0, -1)) {
      f.rawAppend(ch)
      expect(await f.log.poll()).toBeUndefined()
    }
    f.rawAppend('\n')
    expect(await f.log.poll()).toEqual({ requestId: old, from: old, to: next })
    expect(await f.log.poll()).toEqual({ requestId: old, from: old, to: next })
    f.log.cancel()
    expect(await f.log.poll()).toBeUndefined()
  })

  it.each(['no text', 'foreign exit', 'foreign cancel'])('root transition ownership: %s', async (scope) => {
    const f = fixture()
    f.log.arm(old, 'owner')
    f.append(stop + exit(scope === 'foreign exit' ? foreign : old))
    await f.log.poll()
    f.log.cancel('other-request')
    f.append(start() + create() + stream() + (scope === 'no text' ? sent(foreign) : sent()))
    expect(await f.log.poll()).toEqual(
      scope === 'foreign cancel' ? { requestId: 'owner', from: old, to: next } : undefined,
    )
  })

  it.each([next, null])('resume %s ignores an old stream and accepts only a fresh target', async (target) => {
    const f = fixture()
    f.append(selected() + stream())
    f.log.arm(old, 'resume', target)
    f.append(stream(old))
    expect(await f.log.poll()).toBeUndefined()
    f.log.cancel('foreign-request')
    f.append(start(true) + create(foreign) + stream(foreign))
    expect(await f.log.poll()).toBeUndefined()
    f.append(selected() + stream())
    expect(await f.log.poll()).toEqual({ requestId: 'resume', from: old, to: next })
  })

  it('does not consume an older branch or a truncated log', async () => {
    const f = fixture()
    f.append(stop + start() + create() + stream())
    f.log.arm(old)
    fs.writeFileSync(f.file, '')
    expect(await f.log.poll()).toBeUndefined()
    expect(f.log.caughtUp).toBe(false)
    f.append(stop + start() + create() + stream())
    expect(await f.log.poll()).toBeUndefined()
  })

  it.each(['missing at arm', 'removed', 'partial line'])(
    'does not classify an unreadable source as drained: %s',
    async (state) => {
      const f = fixture()
      if (state === 'missing at arm') fs.unlinkSync(f.file)
      f.log.arm(old, 'owner')
      if (state === 'removed') fs.unlinkSync(f.file)
      if (state === 'partial line') f.rawAppend('I1204 partial')
      expect(await f.log.poll()).toBeUndefined()
      expect(f.log.caughtUp).toBe(false)
      fs.writeFileSync(f.file, '')
      await f.log.poll()
      expect(f.log.caughtUp).toBe(false)
      f.log.arm(old, 'next')
      await f.log.poll()
      expect(f.log.caughtUp).toBe(true)
    },
  )

  it.each(['rewind', 'resume'] as const)('rejects delayed records of an earlier %s to the same UUID', async (kind) => {
    const f = fixture()
    const text = kind === 'rewind' ? rewind() + revert() + stream(old) : selected() + stream()
    f.log.arm(old, 'first', kind === 'resume' ? next : undefined)
    f.log.cancel('first')
    f.log.arm(old, 'second', kind === 'resume' ? next : undefined)
    f.append(text, Date.now() - 1000)
    expect(await f.log.poll()).toBeUndefined()
    f.append(text)
    expect(await f.log.poll()).toEqual({ requestId: 'second', from: old, to: kind === 'rewind' ? old : next })
  })
})
