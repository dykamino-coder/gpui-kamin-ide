import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { AntigravityRewindLog } from './antigravity-rewind-log'

const old = 'ccc16cda-e1a6-43d7-b5b2-1fc161522b24'
const next = 'cb898622-6ba0-4ecc-93f1-58fc13def060'
const foreign = '30af9b66-c0a6-40a8-95d3-85658961ef92'
const stop = 'conversation_manager.go:1219] Stopping conversation stream\n'
const start = (agent = false) => `conversation_manager.go:836] Starting new conversation (agent=${agent})\n`
const create = (id = next) => `server.go:1269] Created conversation ${id} (backend=BACKEND_TYPE_UNSPECIFIED)\n`
const stream = (id = next) => `server.go:1287] Starting conversation update stream for ${id}\n`
const rewind = (id = old, step = 3) =>
  `conversation_manager.go:2215] Rewinding conversation ${id} to step ${step} (conversationOnly=false)\n`
const revert = (id = old, step = 3) => `server.go:2758] Reverted conversation ${id} to step ${step}, reverted URIs:\n`
const roots: string[] = []
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-rewind-log-'))
  roots.push(dir)
  const file = path.join(dir, 'cli-debug.log')
  fs.writeFileSync(file, '')
  return { file, log: new AntigravityRewindLog(file), append: (text: string) => fs.appendFileSync(file, text) }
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
    expect(f.log.poll()).toEqual(accepted ? { from: old, to: old } : undefined)
  })

  it.each([
    { name: 'root fork', text: stop + start() + create() + stream(), accepted: true },
    { name: 'foreign stream UUID', text: stop + start() + create() + stream(foreign), accepted: false },
    { name: 'child agent', text: stop + start(true) + create() + stream(), accepted: false },
    { name: 'unconfirmed stop', text: start() + create() + stream(), accepted: false },
    { name: 'no root creation', text: stop + create() + stream(), accepted: false },
    { name: 'current conversation', text: stop + start() + create(old) + stream(old), accepted: false },
    { name: 'created only', text: stop + start() + create(), accepted: false },
    { name: 'child interleaved', text: stop + start() + start(true) + create() + stream(), accepted: false },
  ])('$name', ({ text, accepted }) => {
    const f = fixture()
    f.log.arm(old)
    f.append(text)
    expect(f.log.poll()).toEqual(accepted ? { from: old, to: next } : undefined)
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
    const text = stop + start() + create() + stream()
    for (const ch of text.slice(0, -1)) {
      f.append(ch)
      expect(f.log.poll()).toBeUndefined()
    }
    f.append('\n')
    expect(f.log.poll()).toEqual({ from: old, to: next })
    expect(f.log.poll()).toEqual({ from: old, to: next })
    f.log.cancel()
    expect(f.log.poll()).toBeUndefined()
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
})
