import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./plugin-snapshot', () => ({ buildPluginSnapshots: async () => ({}) }))
vi.mock('./plugin-hooks', async (original) => ({
  ...await original<typeof import('./plugin-hooks')>(),
  scopedToolHookPlugins: async () => [],
}))
import { readEntrypointMd, syncUserData, resetSyncTimers } from './sync-client'
import { componentResources } from './component-resources'
import {
  createResourceBudget,
  COMPONENT_MAX_BYTES,
  COMPONENT_MAX_ENTRIES,
  SYNC_MAX_BODY_BYTES,
  isPublishableResource,
} from '@kamin/bridge-contracts/component-limits'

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
    vi.fn(async (url, options) => {
      if (!url.endsWith('/published')) bodies.push(await new Response(options.body).text())
      return new Response('{}')
    }),
  )
  const claude = path.join(root, '.kbridge')
  const write = (relative: string, text: string | Buffer) => {
    fs.mkdirSync(path.dirname(path.join(claude, relative)), { recursive: true })
    fs.writeFileSync(path.join(claude, relative), text)
  }
  write('settings.json', '{"statusLine":"x","model":"stays here"}')
  write('CLAUDE.md', 'MEMORY')
  write('commands/cmd.md', 'COMMAND')
  write('skills/good/SKILL.md', 'GOOD')
  write('skills/good/ref.md', 'REF')
  return { claude, write, bodies }
}

function failsWith(code: string, target: (p: string) => boolean, method: 'readdir' | 'open') {
  const original = fs.promises[method] as (...args: any[]) => Promise<any>
  vi.spyOn(fs.promises, method).mockImplementation(((file: fs.PathLike, ...rest: any[]) =>
    target(String(file))
      ? Promise.reject(Object.assign(new Error(`${code}: synthetic`), { code }))
      : original.call(fs.promises, file, ...rest)) as any)
}

// Class: one failing component never stops the rest of the user publication.
const FAILURES: Record<string, (claude: string, write: (relative: string, text: string) => void) => void> = {
  'entry limit': (claude, write) => {
    // Only the directory listing matters here. Opening even the first real
    // file before rejecting the oversized tree is a failure.
    write('skills/bad/references/f0.js', 'x')
    const dir = path.join(claude, 'skills/bad/references')
    const read = fs.promises.readdir.bind(fs.promises)
    const list = async (file: fs.PathLike, options: { withFileTypes: true }) => {
      const entries = await read(file, options)
      if (String(file) !== dir || !options?.withFileTypes) return entries
      const sample = entries[0]!
      return Array.from({ length: COMPONENT_MAX_ENTRIES }, (_, i) =>
        Object.create(sample, { name: { value: `f${i}.js` } }) as fs.Dirent)
    }
    vi.spyOn(fs.promises, 'readdir').mockImplementation(list as typeof fs.promises.readdir)
  },
  'byte limit': (_c, write) => {
    const chunk = 'y'.repeat(1024 * 1024 - 16)
    for (let i = 0; i * chunk.length <= COMPONENT_MAX_BYTES; i++) write(`skills/bad/data${i}.txt`, chunk)
  },
  'unreadable folder': (claude) => failsWith('EACCES', (p) => p === path.join(claude, 'skills/bad'), 'readdir'),
  'unreadable entrypoint': (claude) =>
    failsWith('EPERM', (p) => p === path.join(claude, 'skills/bad/SKILL.md'), 'open'),
  'unreadable nested command folder': (claude) =>
    failsWith('EACCES', (p) => p === path.join(claude, 'commands/bad'), 'readdir'),
}

it.each(Object.keys(FAILURES))('publishes everything else when one component fails: %s', async (failure) => {
  const { claude, write, bodies } = home()
  write('skills/bad/SKILL.md', 'BAD')
  write('commands/bad/nested.md', 'NESTED')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  FAILURES[failure]!(claude, write)
  const reads = failure === 'entry limit' ? vi.spyOn(fs.promises, 'open') : undefined
  expect((await syncUserData('ws://test', 'token')).ok).toBe(true)
  const body = JSON.parse(bodies.at(-1)!)
  expect(body.settings).toBe('{"statusLine":"x"}')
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
  if (reads) {
    expect(reads.mock.calls.filter(([name]) => String(name).includes('references'))).toHaveLength(0)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining(`more than ${COMPONENT_MAX_ENTRIES} entries`))
  }
  // One visible line names the skipped component.
  expect(warn.mock.calls.filter((call) => String(call[0]).includes(`${path.sep}bad`))).toHaveLength(1)
})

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
  const published = Object.keys((await componentResources(path.join(claude, 'skills/s'))).files).sort()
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

it('publishes the entrypoint once without walking dependencies or losing real resources', async () => {
  const { claude, write, bodies } = home()
  write('skills/good/lib/node_modules/package/SKILL.md', 'DEPENDENCY')
  write('skills/good/lib/help.md', 'HELP')
  write('commands/node_modules/package/no.md', 'DEPENDENCY')
  const list = vi.spyOn(fs.promises, 'readdir')
  const read = vi.spyOn(fs.promises, 'open')
  await syncUserData('ws://test', 'token')
  expect(list.mock.calls.filter(([file]) => String(file).includes('node_modules'))).toHaveLength(0)
  const entry = path.join(claude, 'skills/good/SKILL.md')
  expect(read.mock.calls.filter(([file]) => file === entry)).toHaveLength(1)
  expect(bodies[0]).not.toContain('DEPENDENCY')
  expect(JSON.parse(bodies[0]!).skills['good/lib/help.md']).toBe('HELP')
})

it('reuses unchanged skill text and refreshes changed resources without dropping a BOM or including binary data', async () => {
  const { claude, write, bodies } = home()
  write('skills/good/SKILL.md', '\ufeffstart')
  write('skills/good/ref.md', '\ufeffhello')
  write('skills/good/data.bin', Buffer.from('x'.repeat(9000) + '\0'))
  const read = vi.spyOn(fs.promises, 'open')
  const send = async () => {
    resetSyncTimers()
    await syncUserData('ws://test', 'token')
    return JSON.parse(bodies.at(-1)!).skills
  }
  const first = await send()
  expect(first['good/SKILL.md'].startsWith('\ufeffstart')).toBe(true)
  expect(first['good/ref.md']).toBe('\ufeffhello')
  expect(first['good/data.bin']).toBeUndefined()
  expect(await send()).toEqual(first)
  const reads = () => read.mock.calls.filter(([file]) => String(file).startsWith(path.join(claude, 'skills/good')))
  expect(reads()).toHaveLength(3)
  write('skills/good/new.md', '\ufeffworld')
  fs.renameSync(path.join(claude, 'skills/good/new.md'), path.join(claude, 'skills/good/ref.md'))
  expect((await send())['good/ref.md']).toBe('\ufeffworld')
  expect(reads()).toHaveLength(4)
})

it('reserves whole resources by skill path even if a later directory reads first', async () => {
  const { claude, write } = home()
  write('skills/a/SKILL.md', 'A')
  write('skills/a/ref.md', 'AAA')
  write('skills/z/SKILL.md', 'Z')
  write('skills/z/ref.md', 'Z')
  let release!: () => void
  const ready = new Promise<void>(resolve => { release = resolve })
  const read = fs.promises.open
  vi.spyOn(fs.promises, 'open').mockImplementation(async (file, options) => {
    if (file === path.join(claude, 'skills/a/ref.md')) await ready
    const body = await read(file, options)
    if (file === path.join(claude, 'skills/good/ref.md')) setImmediate(release)
    return body
  })
  const sources: Record<string, string> = {}
  const result = await readEntrypointMd(path.join(claude, 'skills'), 'skills', sources, undefined, createResourceBudget(4, 2))
  expect(result['a/ref.md']).toBe('AAA')
  expect(result['good/ref.md']).toBeUndefined()
  expect(result['good/SKILL.md']).toContain('GOOD')
  expect(sources['skills/good/ref.md']).toBeUndefined()
  expect(result['z/ref.md']).toBe('Z')
})

it('counts JSON escaping before upload without splitting resource sets or losing settings', async () => {
  const { write, bodies } = home()
  const text = '"'.repeat(950_000)
  for (const name of ['a', 'b']) {
    write('skills/' + name + '/SKILL.md', name)
    for (let i = 0; i < 3; i++) write('skills/' + name + '/doc' + i, text)
  }
  expect((await syncUserData('ws://test', 'token')).ok).toBe(true)
  const raw = bodies[0]!
  expect(Buffer.byteLength(raw)).toBeLessThanOrEqual(SYNC_MAX_BODY_BYTES)
  const body = JSON.parse(raw)
  expect(body.settings).toBe('{"statusLine":"x"}')
  expect(body.skills['b/SKILL.md']).toBeDefined()
  expect(body.skills['good/ref.md']).toBe('REF')
  for (let i = 0; i < 3; i++) {
    expect(body.skills['a/doc' + i]).toHaveLength(text.length)
    expect(body.skills['b/doc' + i]).toBeUndefined()
    expect(body.componentSources['skills/b/doc' + i]).toBeUndefined()
  }
})

it('stops reading an oversized resource set as soon as the remaining quota is exceeded', async () => {
  const { claude, write } = home()
  // Place b outside the first four speculative readers.
  for (const name of ['aa', 'ab', 'ac']) write('skills/' + name + '/SKILL.md', name)
  const chunk = 'x'.repeat(512 * 1024)
  for (const name of ['a', 'b']) {
    write('skills/' + name + '/SKILL.md', name)
    for (let i = 0; i < 4; i++) write('skills/' + name + '/part' + i, chunk)
  }
  const read = vi.spyOn(fs.promises, 'open')
  const budget = createResourceBudget(chunk.length * 4 + 3)
  const files = await readEntrypointMd(path.join(claude, 'skills'), 'skills', {}, undefined, budget)
  expect(files['a/part3']).toHaveLength(chunk.length)
  expect(files['b/part0']).toBeUndefined()
  expect(files['good/ref.md']).toBe('REF')
  expect(read.mock.calls.filter(([name]) => String(name).includes(path.join('b', 'part')))).toHaveLength(1)
})

it.each([['FROM CODEX', 'MEMORY\n\nFROM CODEX'], ['MEMORY', 'MEMORY'], ['', 'MEMORY']])(
  'sends both files with what the person tells every agent, and the same text once: %j', async (other, sent) => {
    const { write, bodies } = home()
    write('AGENTS.md', other)
    await syncUserData('ws://test', 'token')
    expect(JSON.parse(bodies.at(-1)!).claudeMd).toBe(sent)
  })
