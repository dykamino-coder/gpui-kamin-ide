import { testDirectorySync } from '../../../test-support/test-directory.mts'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import v8 from 'node:v8'
import vm from 'node:vm'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SharedWhileHeld } from './shared-while-held'
import { UnifiedLog } from './unified-log'
import { liveManifests, loadManifest, resetManifestCacheForTests, saveManifest } from './manifest'
import type { ConversationManifest } from './manifest'

v8.setFlagsFromString('--expose-gc')
const collect = vm.runInNewContext('gc') as () => void

/** A weak target stays alive until the current job ends: leave it, then collect. */
async function collectGarbage(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    collect()
  }
}

describe('SharedWhileHeld', () => {
  it('gives every holder the same object and forgets one nobody holds', async () => {
    const shared = new SharedWhileHeld<{ id: number }>()
    const held = { id: 1 }
    shared.set('kept', held)
    shared.set('dropped', { id: 2 })
    await collectGarbage()
    expect(shared.get('kept')).toBe(held)
    expect(shared.get('dropped')).toBeUndefined()
    expect(shared.live()).toBe(1)
  })

  it('keeps a newer object when the older one of the key is collected', async () => {
    const shared = new SharedWhileHeld<{ id: number }>()
    shared.set('key', { id: 1 })
    await collectGarbage()
    const newer = { id: 2 }
    shared.set('key', newer)
    await collectGarbage()
    expect(shared.get('key')).toBe(newer)
  })
})

describe('conversation memory', () => {
  let dir: string
  beforeEach(() => {
    dir = testDirectorySync(path.join(os.tmpdir(), 'conv-memory-'))
    UnifiedLog.resetForTests()
    resetManifestCacheForTests()
  })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  const entry = (uuid: string) => ({ type: 'user', uuid, message: { role: 'user', content: uuid } })

  it('keeps no log writer for conversations nobody uses any more', async () => {
    for (let chat = 0; chat < 20; chat += 1) {
      UnifiedLog.of(path.join(dir, `chat-${chat}.jsonl`)).append([entry(`u-${chat}`)] as never)
    }
    const file = path.join(dir, 'held.jsonl')
    const held = UnifiedLog.of(file)
    held.append([entry('first')] as never)
    await collectGarbage()
    expect(UnifiedLog.liveWriters()).toBe(1)
    // A holder and a later caller still append through one chain state.
    expect(UnifiedLog.of(file)).toBe(held)
    // A released writer comes back with what its file holds.
    expect(UnifiedLog.of(path.join(dir, 'chat-7.jsonl')).has('u-7')).toBe(true)
  })

  it('reads the size of a log without building its writer', () => {
    const file = path.join(dir, 'sized.jsonl')
    fs.writeFileSync(file, 'x'.repeat(42))
    expect(UnifiedLog.sizeOf(file)).toBe(42)
    expect(UnifiedLog.sizeOf(path.join(dir, 'absent.jsonl'))).toBe(0)
    expect(UnifiedLog.liveWriters()).toBe(0)
  })

  it('keeps no manifest for conversations nobody uses any more', async () => {
    const manifest = (chat: string): ConversationManifest => ({
      version: 1,
      id: chat,
      dir: path.join(dir, chat),
      createdAt: '',
      segments: [
        {
          engine: 'claude',
          nativeId: chat,
          settingsDir: dir,
          model: null,
          startedAt: '',
          pump: { file: null, pos: 0 },
        },
      ],
      active: 0,
    })
    for (let chat = 0; chat < 20; chat += 1) {
      fs.mkdirSync(path.join(dir, `c${chat}`))
      saveManifest(manifest(`c${chat}`))
    }
    const held = loadManifest(path.join(dir, 'c3'))
    await collectGarbage()
    expect(liveManifests()).toBe(1)
    // The switch and the pump still update one object.
    expect(loadManifest(path.join(dir, 'c3'))).toBe(held)
    expect(loadManifest(path.join(dir, 'c9'))?.id).toBe('c9')
  })
})
