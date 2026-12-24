import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it } from 'vitest'
import { hashPluginHook } from './plugin-snapshot'
import { readProjectHooks } from './project-hooks'

const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'project-hooks-'))
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }))

it('a declaration keeps its identity when its file is written in another order', async () => {
  fs.mkdirSync(path.join(folder, '.claude'))
  const identity = async (handler: string) => {
    fs.writeFileSync(path.join(folder, '.claude', 'settings.json'), `{"hooks":{"Stop":[{"hooks":[${handler}]}]}}`)
    const [entry] = (await readProjectHooks(folder)).Stop as Array<{ matcher?: string; hooks: unknown[] }>
    return hashPluginHook('Stop', entry!.matcher, entry!.hooks[0])
  }
  const first = await identity('{"type":"command","command":"a","env":{"X":"1","Y":"2"}}')
  expect(await identity('{"env":{"Y":"2","X":"1"},"command":"a","type":"command"}')).toBe(first)
  expect(await identity('{"type":"command","command":"b","env":{"X":"1","Y":"2"}}')).not.toBe(first)
})
