import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * INC-2026-0070 side issue: a cold resume whose settings directory is gone
 * rebuilt it from the project slug and turned every hyphen of the token id
 * into an underscore, so a duplicate token directory appeared next to the
 * real one. The slug (and so the resume itself) was unaffected; these tests
 * pin that the rebuilt path keeps the slug AND reuses the real token dir.
 */

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

const TOKEN = '8a07ae2d-9d0f-4c1e-9a55-000000000001'
const SESSION = '00000000-0000-4000-8000-0000000000aa'
const CONV = '00000000-0000-4000-8000-000000000001'

let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

async function freshHelpers(): Promise<typeof import('./session-resume-helpers')> {
  vi.resetModules()
  await import('reflect-metadata')
  return import('./session-resume-helpers')
}

const slugOf = (p: string): string => path.resolve(p).replace(/[^a-zA-Z0-9]/g, '-')

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-0070-slug-'))
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
})

afterEach(() => {
  if (envBefore.HOME === undefined) delete process.env.HOME
  else process.env.HOME = envBefore.HOME
  if (envBefore.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = envBefore.USERPROFILE
  if (path.basename(home).startsWith('inc-0070-slug-')) fs.rmSync(home, { recursive: true, force: true })
})

describe('INC-2026-0070: reverseSlugToPath keeps the real token directory', () => {
  it('reuses an existing token directory with the same slug', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    expect(SESSIONS_BASE.startsWith(home)).toBe(true)
    const tokenDir = `${TOKEN}-C_Projects_my-app`
    fs.mkdirSync(path.join(SESSIONS_BASE, tokenDir, 'other-session'), { recursive: true })
    const original = path.join(SESSIONS_BASE, tokenDir, SESSION)

    const rebuilt = helpers.reverseSlugToPath(slugOf(original), TOKEN)

    expect(rebuilt).toBe(original)
    expect(slugOf(rebuilt!)).toBe(slugOf(original))
  })

  it('restores the caller token id literally when no token directory survives', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    const original = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_cmscompilation`, SESSION)

    const rebuilt = helpers.reverseSlugToPath(slugOf(original), TOKEN)

    expect(rebuilt).toBe(original)
  })

  it('keeps the legacy underscore reconstruction for a foreign or unknown token', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    const original = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_x`, SESSION)

    const rebuilt = helpers.reverseSlugToPath(slugOf(original))

    expect(rebuilt).toBe(path.join(SESSIONS_BASE, `${TOKEN.replace(/-/g, '_')}_C_Projects_x`, SESSION))
    // The slug — what the CLI uses to find the transcript — is preserved anyway.
    expect(slugOf(rebuilt!)).toBe(slugOf(original))
  })

  it('a cold resume after the settings dir vanished creates no duplicate token directory', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    const tokenDir = `${TOKEN}-C_Projects_cmscompilation`
    const settingsDir = path.join(SESSIONS_BASE, tokenDir, SESSION)
    const slugDir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    fs.writeFileSync(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    // The token's other sessions survived; this session's own directory did not.
    fs.mkdirSync(path.join(SESSIONS_BASE, tokenDir, 'sibling'), { recursive: true })

    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
    expect(fs.readdirSync(SESSIONS_BASE)).toEqual([tokenDir])
  })
})

describe('independent Antigravity conversations stay resumable', () => {
  it.each(['antigravity', 'claude'])(
    'does not infer a chain from a %s projection to an older Antigravity chat',
    async (engine) => {
      const helpers = await freshHelpers()
      const settingsDir = path.join(home, 'settings')
      const dir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
      fs.mkdirSync(dir, { recursive: true })
      const previous = path.join(dir, 'previous.jsonl')
      const current = path.join(dir, 'current.jsonl')
      fs.writeFileSync(
        previous,
        JSON.stringify({
          engine: 'antigravity',
          type: 'user',
          uuid: 'a'.repeat(64),
          timestamp: '2026-12-03T01:00:00Z',
        }) + '\n',
      )
      fs.writeFileSync(
        current,
        JSON.stringify({ engine, type: 'user', uuid: 'b'.repeat(64), timestamp: '2026-12-03T02:00:00Z' }) + '\n',
      )
      // Reopening A after /clear touches its projection more recently than B.
      fs.utimesSync(current, 100, 100)
      fs.utimesSync(previous, 200, 200)

      expect(await helpers.resolveNewestInChain(settingsDir, 'current')).toBeNull()
    },
  )
})

describe('resume by id stays within the caller token', () => {
  it.each(['main', 'sidechain', 'accounting'])(
    'follows the main tip with a %s tail and zero, one or two continuations',
    async (tail) => {
      const helpers = await freshHelpers()
      const settingsDir = path.join(home, 'settings')
      const dir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
      fs.mkdirSync(dir, { recursive: true })
      const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
      const base = [
        { type: 'user', uuid: id(1), parentUuid: null },
        { type: 'assistant', uuid: id(2), parentUuid: id(1) },
      ]
      const extra =
        tail === 'main'
          ? []
          : [
              {
                type: tail === 'sidechain' ? 'assistant' : 'system',
                subtype: 'api_usage',
                isSidechain: tail === 'sidechain',
                uuid: id(99),
                parentUuid: id(1),
              },
            ]
      const write = (name: string, rows: unknown[], time: number) => {
        const file = path.join(dir, name + '.jsonl')
        fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
        fs.utimesSync(file, time, time)
      }
      write('base', [...base, ...extra], 100)
      // A newer copy must never hide a real continuation.
      write('copy', [...base, ...extra], 400)
      for (let count = 0; count <= 2; count++) {
        if (count)
          write(
            'next' + count,
            [
              ...base,
              ...extra,
              {
                type: 'user',
                uuid: id(2 + count),
                parentUuid: id(2),
              },
            ],
            100 + count * 100,
          )
        expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBe(count ? 'next' + count : null)
      }
    },
  )

  it('reads only the needed tail of a long base and candidate', async () => {
    const helpers = await freshHelpers()
    const lines = await import('./jsonl-lines')
    const original = lines.readJsonlLinesBackwards
    const reads = new Map<string, number>()
    const spy = vi.spyOn(lines, 'readJsonlLinesBackwards').mockImplementation(async function* (file, ...args) {
      for await (const line of original(file, ...args)) {
        reads.set(file, (reads.get(file) ?? 0) + 1)
        yield line
      }
    })
    try {
      const settingsDir = path.join(home, 'settings')
      const dir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
      fs.mkdirSync(dir, { recursive: true })
      const history = Array.from({ length: 100_000 }, () => JSON.stringify({ type: 'assistant', uuid: CONV })).join(
        '\n',
      )
      const base = path.join(dir, 'base.jsonl')
      const next = path.join(dir, 'next.jsonl')
      fs.writeFileSync(base, history + '\n')
      fs.writeFileSync(next, history + '\n' + JSON.stringify({ type: 'user', uuid: SESSION, parentUuid: CONV }) + '\n')
      fs.utimesSync(base, 100, 100)
      fs.utimesSync(next, 200, 200)
      expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBe('next')
      expect(reads.get(base)).toBe(1)
      expect(reads.get(next)).toBe(1)
    } finally {
      spy.mockRestore()
    }
  })

  it('selects only the requested tip ancestor chain across branch shapes', async () => {
    for (const kind of ['sibling', 'descendant', 'cycle', 'invalid', 'newer sibling']) {
      const helpers = await freshHelpers()
      const settingsDir = path.join(home, 'settings')
      const dir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
      fs.mkdirSync(dir, { recursive: true })
      const id = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, '0')}`
      const records = Array.from({ length: 250 }, (_, i) => ({
        type: 'assistant',
        uuid: id(i + 1),
        parentUuid: i ? id(i) : null,
      }))
      const write = (name: string, rows: unknown[], time: number) => {
        const file = path.join(dir, `${name}.jsonl`)
        fs.writeFileSync(file, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
        fs.utimesSync(file, time, time)
      }
      write('base', records, 100)
      const descendant = [...records, { type: 'user', uuid: id(251), parentUuid: id(250) }]
      const sibling = [...records.slice(0, 100), { type: 'user', uuid: id(300), parentUuid: id(100) }]
      if (kind === 'newer sibling') write('descendant', descendant, 200)
      const candidate =
        kind === 'descendant'
          ? descendant
          : kind === 'cycle'
            ? [
                ...records,
                { type: 'user', uuid: id(301), parentUuid: id(302) },
                { type: 'assistant', uuid: id(302), parentUuid: id(301) },
              ]
            : kind === 'invalid'
              ? [{ type: 'user', uuid: 'arbitrary', parentUuid: id(250) }]
              : sibling
      write('newest', candidate, 300)
      expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBe(
        kind === 'descendant' ? 'newest' : kind === 'newer sibling' ? 'descendant' : null,
      )
    }
  })

  it('uses transcript ancestry independently of nested metadata', async () => {
    for (const kind of ['nested UUID', 'nested timestamp', 'shared transcript']) {
      const helpers = await freshHelpers()
      const { SESSIONS_BASE } = await import('./session-settings')
      const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
      const dir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
      fs.mkdirSync(dir, { recursive: true })
      const base = { type: 'assistant', uuid: CONV, timestamp: '2026-12-03T02:00:00Z' }
      const candidate =
        kind === 'shared transcript'
          ? base
          : {
              type: 'user',
              uuid: SESSION,
              ...(kind === 'nested UUID'
                ? { payload: { uuid: CONV } }
                : { payload: { timestamp: '2026-12-03T01:00:00Z' } }),
            }
      const original = path.join(dir, 'base.jsonl')
      const newest = path.join(dir, 'newest.jsonl')
      fs.writeFileSync(original, JSON.stringify(base) + '\n')
      fs.writeFileSync(newest, JSON.stringify(candidate) + '\n')
      fs.utimesSync(original, 100, 100)
      fs.utimesSync(newest, 200, 200)
      expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBeNull()
    }
  })
  const OTHER = '8a07ae2d-9d0f-4c1e-9a55-000000000002'

  it('does not hand out another token settings dir for a known conversation id', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
    fs.mkdirSync(settingsDir, { recursive: true })
    const slugDir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    const jsonl = path.join(slugDir, `${CONV}.jsonl`)
    fs.writeFileSync(jsonl, '{"type":"user","uuid":"u1"}\n')

    expect(await helpers.findOrRecreateSettingsDir(CONV, OTHER)).toBeNull()
    // Nothing was created for the caller and the owner's transcript is untouched.
    expect(fs.readdirSync(SESSIONS_BASE)).toEqual([`${TOKEN}-C_Projects_app`])
    expect(fs.readFileSync(jsonl, 'utf8')).toBe('{"type":"user","uuid":"u1"}\n')
    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
  })

  it('does not restore another token archived transcript', async () => {
    const helpers = await freshHelpers()
    const archive = await import('./transcript-archive')
    const { SESSIONS_BASE } = await import('./session-settings')
    const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
    const slugDir = path.join(home, '.claude', 'projects', slugOf(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    const jsonl = path.join(slugDir, `${CONV}.jsonl`)
    fs.writeFileSync(jsonl, '{"type":"user","uuid":"u1","message":{"role":"user","content":"hi"}}\n')
    expect(await archive.archiveTranscript(jsonl, CONV)).toBe(true)
    fs.rmSync(slugDir, { recursive: true, force: true })

    expect(await helpers.findOrRecreateSettingsDir(CONV, OTHER)).toBeNull()
    expect(fs.existsSync(jsonl)).toBe(false)
    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
  })

  it('slugOwnedBy matches the token segment only', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-settings')
    const mine = slugOf(path.join(SESSIONS_BASE, `${TOKEN}-C_x`, SESSION))
    const bare = slugOf(path.join(SESSIONS_BASE, TOKEN, SESSION))
    const legacy = slugOf(path.join(SESSIONS_BASE, `${TOKEN.replace(/-/g, '_')}_C_x`, SESSION))
    expect(helpers.slugOwnedBy(mine, TOKEN)).toBe(true)
    expect(helpers.slugOwnedBy(bare, TOKEN)).toBe(true)
    expect(helpers.slugOwnedBy(legacy, TOKEN)).toBe(true)
    expect(helpers.slugOwnedBy(mine, OTHER)).toBe(false)
    expect(helpers.slugOwnedBy(mine, '')).toBe(false)
  })
})
