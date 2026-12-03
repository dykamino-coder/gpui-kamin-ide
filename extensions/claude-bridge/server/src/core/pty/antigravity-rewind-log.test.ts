import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AntigravityRewindLog } from './antigravity-rewind-log'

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
function stamped(text: string, at = Date.now()): string {
  const date = new Date(at)
  const two = (n: number) => String(n).padStart(2, '0')
  const time = `I${two(date.getMonth() + 1)}${two(date.getDate())} ${two(date.getHours())}:${two(date.getMinutes())}:${two(date.getSeconds())}.${String(date.getMilliseconds()).padStart(3, '0')}000    3280 `
  return text.replace(/^(.+)$/gm, `${time}$1`)
}
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rewind-log-'))
  roots.push(dir)
  const file = path.join(dir, 'cli-debug.log')
  fs.writeFileSync(file, '')
  return {
    file,
    log: new AntigravityRewindLog(file),
    append: (text: string, at?: number) => fs.appendFileSync(file, stamped(text, at)),
    rawAppend: (text: string) => fs.appendFileSync(file, text),
  }
}
afterEach(() => {
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true })
})

describe('process-owned rewind provenance', () => {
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
  ])('same-root revert: $name', ({ text, accepted }) => {
    const f = fixture()
    f.log.arm(old)
    f.append(text)
    expect(f.log.poll()).toEqual(accepted ? { requestId: old, from: old, to: old } : undefined)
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
  ])('$name', ({ text, accepted }) => {
    const f = fixture()
    f.log.arm(old)
    if (text !== start() + create() + stream() || accepted) {
      f.append(stop + exit())
      f.log.poll()
      expect(f.log.rootExited).toBe(true)
    }
    f.append(text + sent())
    expect(f.log.poll()).toEqual(accepted ? { requestId: old, from: old, to: next } : undefined)
  })

  it.each(['unarmed', 'before confirmation', 'cancelled', 'other process'])(
    'rejects a matching sequence %s',
    (scope) => {
      const f = fixture()
      const text = stop + start() + create() + stream()
      if (scope === 'before confirmation') f.append(text)
      if (scope !== 'unarmed') f.log.arm(old)
      if (scope === 'cancelled') f.log.cancel()
      if (scope === 'other process') fixture().append(text)
      else if (scope !== 'before confirmation') f.append(text)
      expect(f.log.poll()).toBeUndefined()
    },
  )

  it('preserves split lines and retries publication until acknowledged', () => {
    const f = fixture()
    f.log.arm(old)
    f.append(stop + exit())
    f.log.poll()
    const text = stamped(start() + create() + stream() + sent())
    for (const ch of text.slice(0, -1)) {
      f.rawAppend(ch)
      expect(f.log.poll()).toBeUndefined()
    }
    f.rawAppend('\n')
    expect(f.log.poll()).toEqual({ requestId: old, from: old, to: next })
    expect(f.log.poll()).toEqual({ requestId: old, from: old, to: next })
    f.log.cancel()
    expect(f.log.poll()).toBeUndefined()
  })

  it.each(['no text', 'foreign exit', 'foreign cancel'])('root transition ownership: %s', (scope) => {
    const f = fixture()
    f.log.arm(old, 'owner')
    f.append(stop + exit(scope === 'foreign exit' ? foreign : old))
    f.log.poll()
    f.log.cancel('other-request')
    f.append(start() + create() + stream() + (scope === 'no text' ? sent(foreign) : sent()))
    expect(f.log.poll()).toEqual(scope === 'foreign cancel' ? { requestId: 'owner', from: old, to: next } : undefined)
  })

  it.each([next, null])('resume %s ignores an old stream and accepts only a fresh target', (target) => {
    const f = fixture()
    f.append(selected() + stream())
    f.log.arm(old, 'resume', target)
    f.append(stream(old))
    expect(f.log.poll()).toBeUndefined()
    f.log.cancel('foreign-request')
    f.append(start(true) + create(foreign) + stream(foreign))
    expect(f.log.poll()).toBeUndefined()
    f.append(selected() + stream())
    expect(f.log.poll()).toEqual({ requestId: 'resume', from: old, to: next })
  })

  it('does not consume an older branch or a truncated log', () => {
    const f = fixture()
    f.append(stop + start() + create() + stream())
    f.log.arm(old)
    fs.writeFileSync(f.file, '')
    expect(f.log.poll()).toBeUndefined()
    f.append(stop + start() + create() + stream())
    expect(f.log.poll()).toBeUndefined()
  })

  it.each(['rewind', 'resume'] as const)('rejects delayed records of an earlier %s to the same UUID', (kind) => {
    const f = fixture()
    const text = kind === 'rewind' ? rewind() + revert() + stream(old) : selected() + stream()
    f.log.arm(old, 'first', kind === 'resume' ? next : undefined)
    f.log.cancel('first')
    f.log.arm(old, 'second', kind === 'resume' ? next : undefined)
    f.append(text, Date.now() - 1000)
    expect(f.log.poll()).toBeUndefined()
    f.append(text)
    expect(f.log.poll()).toEqual({ requestId: 'second', from: old, to: kind === 'rewind' ? old : next })
  })
})
