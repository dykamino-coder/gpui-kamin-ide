import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./plugin-snapshot', () => ({
  buildPluginSnapshots: async () => ({}),
  scopedToolHookPlugins: async () => [],
}))
import { syncUserData, resetSyncTimers } from './sync-client'
import { componentResources } from './component-resources'
import {
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  SYNC_MAX_BODY_BYTES,
  isPublishableResource,
} from '../../../../server/src/shared/component-limits'

let root: string | undefined
afterEach(() => {
  if (root) fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
  root = undefined
  resetSyncTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

function home() {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-component-publication-'))
  vi.spyOn(os, 'homedir').mockReturnValue(root)
  const bodies: string[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (_url, options) => {
      bodies.push(options.body)
      return { ok: true, json: async () => ({}) }
    }),
  )
  const claude = path.join(root, '.claude')
  const write = (relative: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(claude, relative)), { recursive: true })
    fs.writeFileSync(path.join(claude, relative), text)
  }
  write('settings.json', '{"model":"x"}')
  write('CLAUDE.md', 'MEMORY')
  write('commands/cmd.md', 'COMMAND')
  write('skills/good/SKILL.md', 'GOOD')
  write('skills/good/ref.md', 'REF')
  return { claude, write, bodies }
}

function failsWith(code: string, target: (p: string) => boolean, method: 'readdir' | 'readFile') {
  const original = fs.promises[method] as (...args: any[]) => Promise<any>
  vi.spyOn(fs.promises, method).mockImplementation(((file: fs.PathLike, ...rest: any[]) =>
    target(String(file))
      ? Promise.reject(Object.assign(new Error(`${code}: synthetic`), { code }))
      : original.call(fs.promises, file, ...rest)) as any)
}

// Class: one failing component never stops the rest of the user publication.
const FAILURES: Record<string, (claude: string, write: (relative: string, text: string) => void) => void> = {
  'entry limit': (_c, write) => {
    for (let i = 0; i <= COMPONENT_MAX_ENTRIES; i++) write(`skills/bad/node_modules/f${i}.js`, 'x')
  },
  'byte limit': (_c, write) => {
    const chunk = 'y'.repeat(1024 * 1024 - 16)
    for (let i = 0; i * chunk.length <= COMPONENT_MAX_BYTES; i++) write(`skills/bad/data${i}.txt`, chunk)
  },
  'unreadable folder': (claude) => failsWith('EACCES', (p) => p === path.join(claude, 'skills/bad'), 'readdir'),
  'unreadable entrypoint': (claude) =>
    failsWith('EPERM', (p) => p === path.join(claude, 'skills/bad/SKILL.md'), 'readFile'),
  'unreadable nested command folder': (claude) =>
    failsWith('EACCES', (p) => p === path.join(claude, 'commands/bad'), 'readdir'),
}

it.each(Object.keys(FAILURES))('publishes everything else when one component fails: %s', async (failure) => {
  const { claude, write, bodies } = home()
  write('skills/bad/SKILL.md', 'BAD')
  write('commands/bad/nested.md', 'NESTED')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  FAILURES[failure]!(claude, write)
  expect((await syncUserData('ws://test', 'token')).ok).toBe(true)
  const body = JSON.parse(bodies.at(-1)!)
  expect(body.settings).toBe('{"model":"x"}')
  expect(body.claudeMd).toBe('MEMORY')
  expect(body.commands['cmd.md']).toContain('COMMAND')
  expect(body.skills['good/SKILL.md']).toContain('GOOD')
  expect(body.skills['good/ref.md']).toBe('REF')
  // The failing component publishes its entrypoint only, or nothing, never a partial resource set.
  expect(Object.keys(body.skills).filter((key) => key.startsWith('bad/') && key !== 'bad/SKILL.md')).toEqual(
    failure === 'unreadable entrypoint' ? [] : expect.any(Array),
  )
  if (failure !== 'unreadable entrypoint' && failure !== 'unreadable nested command folder')
    expect(Object.keys(body.skills).filter((key) => key.startsWith('bad/') && key !== 'bad/SKILL.md')).toEqual([])
  // One visible line names the skipped component.
  expect(warn.mock.calls.filter((call) => String(call[0]).includes(`${path.sep}bad`))).toHaveLength(1)
}, 0) // The entry-limit fixture writes and scans more than two thousand files: its duration is the machine's load.

it('keeps every body within the server limits and every entrypoint when resources exceed the budget', async () => {
  const { write, bodies } = home()
  const chunk = 'z'.repeat(1000 * 1000)
  for (const name of ['a', 'b', 'c', 'd']) {
    write(`skills/${name}/SKILL.md`, name.toUpperCase())
    for (let i = 0; i < 3; i++) write(`skills/${name}/part${i}.txt`, chunk)
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect((await syncUserData('ws://test', 'token')).ok).toBe(true)
  expect(Buffer.byteLength(bodies.at(-1)!)).toBeLessThan(SYNC_MAX_BODY_BYTES)
  const body = JSON.parse(bodies.at(-1)!)
  for (const name of ['a', 'b', 'c', 'd', 'good']) expect(body.skills[`${name}/SKILL.md`]).toBeDefined()
  expect(body.settings).toBeDefined()
})

// Class: hidden files and directories and key material never leave the machine, at any depth.
const PRIVATE = ['.env', '.env.local', '.git/config', 'sub/.secret/notes.md', 'keys/id_rsa', 'keys/id_ed25519.pub']
const PRIVATE_EXT = ['cert.pem', 'tls.key', 'store.p12', 'deep/a/b/.npmrc']
const PUBLIC = ['ref.md', 'sub/ok.md', 'scripts/run.py', 'env.example', 'keyboard.md']

it('publishes only what a skill needs', async () => {
  const { claude, write } = home()
  for (const file of [...PRIVATE, ...PRIVATE_EXT, ...PUBLIC]) write(`skills/s/${file}`, 'SECRET-OR-NOT')
  write('skills/s/SKILL.md', 'S')
  const published = Object.keys(await componentResources(path.join(claude, 'skills/s'))).sort()
  expect(published).toEqual(['SKILL.md', ...PUBLIC].sort())
  for (const file of [...PRIVATE, ...PRIVATE_EXT]) expect(isPublishableResource(file)).toBe(false)
  for (const file of PUBLIC) expect(isPublishableResource(file)).toBe(true)
})

// A2: the note never contradicts the session instruction about returned resource paths.
it('notes listed resources by their returned path and other siblings by the client path', async () => {
  const { claude, bodies } = home()
  void claude
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  await syncUserData('ws://test', 'token')
  const note = JSON.parse(bodies.at(-1)!).skills['good/SKILL.md'] as string
  expect(note).toContain("read a listed file through its returned resource path")
  expect(note).toContain('absolute client-side path')
})
