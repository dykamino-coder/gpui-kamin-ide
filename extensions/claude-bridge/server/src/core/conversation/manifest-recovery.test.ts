import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeEach, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ projects: '' }))
vi.mock('./native-paths', async (original) => {
  const real = await original<typeof import('./native-paths')>()
  return {
    ...real,
    slugDirOf: (dir: string) => real.slugDirOf(dir, h.projects),
    projectsDir: () => h.projects,
  }
})
const { recoverManifest } = await import('./manifest-recovery')
const { readManifest, resetManifestCacheForTests } = await import('./manifest')
const { unifiedLogPath } = await import('./conversation-ref')
const { UnknownEngineError } = await import('../engine/engines')

const ID = '11111111-2222-4333-8444-555555555555'
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'manifest-recovery-'))
const ref = { id: ID, dir: path.join(root, 'sessions', ID) }
afterAll(() => fs.rmSync(root, { recursive: true, force: true }))
beforeEach(() => {
  fs.rmSync(path.join(root, 'sessions'), { recursive: true, force: true })
  h.projects = path.join(root, 'projects')
  resetManifestCacheForTests()
})

const at = (n: number) => `2026-12-23T10:00:0${n}.000Z`
const said = (role: 'user' | 'assistant', text: string, n: number, engine?: string) => ({
  type: role,
  uuid: `u${n}`,
  parentUuid: null,
  sessionId: 'native',
  timestamp: at(n),
  ...(engine ? { engine } : {}),
  message: { role, content: [{ type: 'text', text }] },
})
const moved = (from: [string, string], to: [string, string], n: number) => ({
  type: 'system',
  subtype: 'engine_switch',
  uuid: `s${n}`,
  parentUuid: null,
  sessionId: ID,
  timestamp: at(n),
  fromEngine: from[0],
  fromModel: from[1],
  engine: to[0],
  model: to[1],
  content: '',
})
function log(...entries: object[]): string {
  const file = unifiedLogPath(ref)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, entries.map((entry) => `${JSON.stringify(entry)}\n`).join(''))
  return file
}

it('reads the engines back from the switches of the log', async () => {
  const entries = [
    said('user', 'first question about engine_switch', 1),
    moved(['claude', 'opus'], ['claude', 'sonnet'], 2),
    moved(['claude', 'sonnet'], ['codex', 'gpt'], 3),
    said('assistant', 'answer of codex', 4, 'codex'),
    moved(['codex', 'gpt'], ['codex', 'gpt-mini'], 5),
  ]
  const file = log(...entries)
  const manifest = await recoverManifest(ref)
  const start = Buffer.byteLength(
    entries
      .slice(0, 2)
      .map((entry) => `${JSON.stringify(entry)}\n`)
      .join(''),
  )
  expect(manifest).toMatchObject({
    id: ID,
    dir: ref.dir,
    active: 1,
    segments: [
      { engine: 'claude', model: 'sonnet', nativeId: null, logStart: 0 },
      { engine: 'codex', model: 'gpt-mini', nativeId: null, logStart: start, syncedTo: fs.statSync(file).size },
    ],
  })
  // The engine that goes on runs in a directory of its own and gets it all.
  const active = manifest!.segments[1]!
  expect(active.settingsDir).not.toBe(ref.dir)
  expect(active.pendingContext).toContain('first question')
  expect(active.pendingContext).toContain('answer of codex')
  expect(readManifest(ref.dir)).toEqual(manifest)
})

it('is read back once for two openings at the same time', async () => {
  log(said('user', 'hi', 1), moved(['claude', 'opus'], ['codex', 'gpt'], 2))
  const [one, two] = await Promise.all([recoverManifest(ref), recoverManifest(ref)])
  expect(one).not.toBeNull()
  expect(two).toBe(one)
})

it('leaves a chat that never changed its engine as it is', async () => {
  log(said('user', 'an engine_switch in the text', 1))
  expect(await recoverManifest(ref)).toBeNull()
  expect(fs.existsSync(ref.dir)).toBe(false)
  expect(await recoverManifest({ id: ID, dir: path.join(root, 'sessions', 'other') })).toBeNull()
})

it('does not hand a chat of an engine this server does not run to another one', async () => {
  log(said('user', 'hi', 1), moved(['claude', 'opus'], ['future-engine', 'x'], 2))
  await expect(recoverManifest(ref)).rejects.toThrow(UnknownEngineError)
  expect(fs.existsSync(ref.dir)).toBe(false)
})

it.each(['statSync', 'readFileSync'] as const)('does not rebuild over an existing manifest on %s EIO', async (op) => {
  log(said('user', 'before', 1), moved(['claude', 'opus'], ['codex', 'gpt'], 2))
  fs.mkdirSync(ref.dir, { recursive: true })
  const file = path.join(ref.dir, 'conversation.json')
  fs.writeFileSync(file, '{"original":true}')
  const fail = () => {
    throw Object.assign(new Error('EIO'), { code: 'EIO' })
  }
  const { statSync, readFileSync } = fs
  if (op === 'statSync')
    vi.spyOn(fs, op).mockImplementation(
      new Proxy(statSync, {
        apply(target, self, args) {
          return String(args[0]) === file ? fail() : Reflect.apply(target, self, args)
        },
      }),
    )
  else
    vi.spyOn(fs, op).mockImplementation(
      new Proxy(readFileSync, {
        apply(target, self, args) {
          return String(args[0]) === file ? fail() : Reflect.apply(target, self, args)
        },
      }),
    )
  try {
    await expect(recoverManifest(ref)).rejects.toThrow('EIO')
  } finally {
    vi.restoreAllMocks()
  }
  expect(fs.readFileSync(file, 'utf8')).toBe('{"original":true}')
})
