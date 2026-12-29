import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { projectOwner } from '../conversation/project-owner'
import { computeProjectSlug } from '../conversation/native-paths'
import * as ancestry from './transcript-ancestry'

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

beforeEach(() => {
  // Reversing a slug after settings disappear requires an uncut CLI name.
  // long-session-path.test.ts covers the irreversible, hashed variant.
  const parent = process.env.BRIDGE_TEST_ISOLATED_ROOT || os.tmpdir()
  home = fs.mkdtempSync(path.join(parent, 's-'))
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
  if (path.basename(home).startsWith('s-')) fs.rmSync(home, { recursive: true, force: true })
})

describe('INC-2026-0070: reverseSlugToPath keeps the real token directory', () => {
  it('reuses an existing token directory with the same slug', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    expect(SESSIONS_BASE.startsWith(home)).toBe(true)
    const tokenDir = `${TOKEN}-C_Projects_my-app`
    fs.mkdirSync(path.join(SESSIONS_BASE, tokenDir, 'other-session'), { recursive: true })
    const original = path.join(SESSIONS_BASE, tokenDir, SESSION)

    const rebuilt = helpers.reverseSlugToPath(computeProjectSlug(original), TOKEN)

    expect(rebuilt).toBe(original)
    expect(computeProjectSlug(rebuilt!)).toBe(computeProjectSlug(original))
  })

  it('restores the caller token id literally when no token directory survives', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const original = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_cmscompilation`, SESSION)

    const rebuilt = helpers.reverseSlugToPath(computeProjectSlug(original), TOKEN)

    expect(rebuilt).toBe(original)
  })

  it('keeps the legacy underscore reconstruction for a foreign or unknown token', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const original = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_x`, SESSION)

    const rebuilt = helpers.reverseSlugToPath(computeProjectSlug(original))

    expect(rebuilt).toBe(path.join(SESSIONS_BASE, `${TOKEN.replace(/-/g, '_')}_C_Projects_x`, SESSION))
    // The slug — what the CLI uses to find the transcript — is preserved anyway.
    expect(computeProjectSlug(rebuilt!)).toBe(computeProjectSlug(original))
  })

  it('a cold resume after the settings dir vanished creates no duplicate token directory', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const tokenDir = `${TOKEN}-C_Projects_cmscompilation`
    const settingsDir = path.join(SESSIONS_BASE, tokenDir, SESSION)
    const slugDir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    fs.writeFileSync(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    // The token's other sessions survived; this session's own directory did not.
    fs.mkdirSync(path.join(SESSIONS_BASE, tokenDir, 'sibling'), { recursive: true })

    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
    expect(fs.readdirSync(SESSIONS_BASE)).toEqual([tokenDir])
  })

  it.each([0, 1])('of two folders with one slug opens the one with the list of engines (%i)', async (holding) => {
    await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const twins = [TOKEN, TOKEN.replace(/-/g, '_')].map((token) => path.join(SESSIONS_BASE, `${token}-C_x`, SESSION))
    for (const dir of twins) fs.mkdirSync(dir, { recursive: true })
    const slug = computeProjectSlug(twins[0]!)
    expect(computeProjectSlug(twins[1]!)).toBe(slug)
    const owner = await projectOwner(SESSIONS_BASE, TOKEN)
    expect(twins).toContain(await owner.settingsDir(slug))
    fs.writeFileSync(path.join(twins[holding]!, 'conversation.json'), '{}')
    expect(await owner.settingsDir(slug)).toBe(twins[holding])
  })
})

describe('independent Antigravity conversations stay resumable', () => {
  it.each(['antigravity', 'claude'])(
    'does not infer a chain from a %s projection to an older Antigravity chat',
    async (engine) => {
      const helpers = await freshHelpers()
      const settingsDir = path.join(home, 'settings')
      const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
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
  it.each([false, true])('rejects a newer sibling sharing only an ancestor (compacted=%s)', async (compacted) => {
    const helpers = await freshHelpers()
    const settingsDir = path.join(home, 'settings')
    const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(dir, { recursive: true })
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    const sibling = { type: 'assistant', uuid: TOKEN, parentUuid: CONV }
    const base = [root, tip]
    const candidate: object[] = [root, tip, sibling]
    if (compacted) {
      candidate.push({
        type: 'system',
        subtype: 'compact_boundary',
        uuid: '00000000-0000-4000-8000-000000000002',
        parentUuid: null,
        logicalParentUuid: TOKEN,
      })
      candidate.push({
        type: 'user',
        uuid: '00000000-0000-4000-8000-000000000003',
        parentUuid: '00000000-0000-4000-8000-000000000002',
        isCompactSummary: true,
      })
    }
    fs.writeFileSync(path.join(dir, 'base.jsonl'), base.map((row) => JSON.stringify(row)).join('\n') + '\n')
    fs.writeFileSync(path.join(dir, 'sibling.jsonl'), candidate.map((row) => JSON.stringify(row)).join('\n') + '\n')
    fs.utimesSync(path.join(dir, 'base.jsonl'), 100, 100)
    fs.utimesSync(path.join(dir, 'sibling.jsonl'), 200, 200)
    expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBeNull()
  })

  it('follows the requested tip through five compact boundaries, not the newest sibling', async () => {
    const helpers = await freshHelpers()
    const settingsDir = path.join(home, 'settings')
    const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(dir, { recursive: true })
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    const rows: object[] = [root, tip]
    let parent = SESSION
    for (let n = 10; n < 20; n += 2) {
      const boundary = `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
      const summary = `00000000-0000-4000-8000-${String(n + 1).padStart(12, '0')}`
      rows.push({
        type: 'system',
        subtype: 'compact_boundary',
        uuid: boundary,
        parentUuid: null,
        logicalParentUuid: parent,
      })
      rows.push({ type: 'user', uuid: summary, parentUuid: boundary, isCompactSummary: true })
      parent = summary
    }
    const files = {
      base: [root, tip],
      continued: rows,
      sibling: [root, { type: 'assistant', uuid: TOKEN, parentUuid: CONV }],
    }
    for (const [i, [id, records]] of Object.entries(files).entries()) {
      const file = path.join(dir, `${id}.jsonl`)
      fs.writeFileSync(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n')
      fs.utimesSync(file, 100 + i, 100 + i)
    }
    expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBe('continued')
  })

  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

  async function chain(files: Record<string, object[]>): Promise<string | null> {
    const helpers = await freshHelpers()
    const settingsDir = path.join(home, 'settings')
    const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(dir, { recursive: true })
    for (const [i, [name, records]] of Object.entries(files).entries()) {
      const file = path.join(dir, `${name}.jsonl`)
      fs.writeFileSync(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n')
      fs.utimesSync(file, 100 + i, 100 + i)
    }
    return helpers.resolveNewestInChain(settingsDir, 'base')
  }

  it('follows a long continuation whose start is far from its end', async () => {
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    // A continuation copies the history and grows: thousands of turns and
    // several compactions after the requested tip, tens of megabytes of text.
    const rows: object[] = [root, tip]
    let parent = SESSION
    const pad = 'x'.repeat(8 * 1024)
    for (let n = 100; n < 3_100; n++) {
      if (n % 600 === 0) {
        rows.push({
          type: 'system',
          subtype: 'compact_boundary',
          uuid: id(n),
          parentUuid: null,
          logicalParentUuid: parent,
        })
      } else
        rows.push({ type: n % 2 ? 'assistant' : 'user', uuid: id(n), parentUuid: parent, message: { content: pad } })
      parent = id(n)
    }
    expect(await chain({ base: [root, tip], continued: rows })).toBe('continued')
  })

  it('finds a parent the CLI wrote after its child', async () => {
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    const continued = [
      root,
      tip,
      { type: 'assistant', uuid: id(3), parentUuid: id(2) },
      { type: 'user', uuid: id(2), parentUuid: SESSION },
    ]
    expect(await chain({ base: [root, tip], continued })).toBe('continued')
  })

  it('does not take a chat made by /branch for the continuation of the chat it copies', async () => {
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    const marked = (row: { uuid: string }, sessionId: string) => ({
      ...row,
      forkedFrom: { sessionId, messageUuid: row.uuid },
    })
    const branch = [root, tip].map((row) => marked(row, 'base'))
    const said = { type: 'user', uuid: id(3), parentUuid: SESSION }
    expect(await chain({ base: [root, tip], branch: [...branch, said] })).toBeNull()
    // What continues a branch repeats the marks of the branch itself.
    const base = [root, tip].map((row) => marked(row, 'older'))
    expect(await chain({ base, continued: [...base, said] })).toBe('continued')
  })

  it('does not take a branch rewound past the requested tip for its continuation', async () => {
    const root = { type: 'user', uuid: CONV, parentUuid: null }
    const tip = { type: 'assistant', uuid: SESSION, parentUuid: CONV }
    // The continuation was rewound to before the requested tip and went on from there.
    const rewound = [
      root,
      tip,
      { type: 'user', uuid: id(2), parentUuid: SESSION },
      { type: 'user', uuid: id(3), parentUuid: CONV },
      { type: 'assistant', uuid: id(4), parentUuid: id(3) },
    ]
    expect(await chain({ base: [root, tip], rewound })).toBeNull()
  })

  /** The proof by its definition: parse every line, walk the tip's branch. */
  function referenceDescends(records: object[], tip: string): boolean {
    const rows = records
      .map((row: any) => {
        const compact = row.type === 'system' && row.subtype === 'compact_boundary'
        if (row.isSidechain || (!compact && row.type !== 'user' && row.type !== 'assistant')) return null
        const parent = compact ? (row.logicalParentUuid ?? row.parentUuid) : row.parentUuid
        return { uuid: row.uuid as string, parent: (parent as string | null) ?? null }
      })
      .filter((row): row is { uuid: string; parent: string | null } => !!row)
    const parents = new Map(rows.map((row) => [row.uuid, row.parent]))
    const seen = new Set<string>()
    for (let link: string | null | undefined = rows.at(-1)?.uuid; link && !seen.has(link); link = parents.get(link)) {
      if (link === tip) return true
      seen.add(link)
    }
    return false
  }

  it('proves the same as a full parse on random branches, rewinds and compactions', async () => {
    const dir = path.join(home, 'random')
    fs.mkdirSync(dir, { recursive: true })
    let seed = 7
    const random = (n: number) => ((seed = (seed * 1103515245 + 12345) % 2 ** 31), seed % n)
    for (let round = 0; round < 60; round++) {
      const records: object[] = []
      const uuids: string[] = []
      for (let n = 0; n < 40; n++) {
        const uuid = id(round * 100 + n)
        const parent = uuids.length && random(5) ? uuids[uuids.length - 1 - random(Math.min(3, uuids.length))]! : null
        const kind = random(10)
        records.push(
          kind === 0
            ? { type: 'system', subtype: 'compact_boundary', uuid, parentUuid: null, logicalParentUuid: parent }
            : kind === 1
              ? { type: 'assistant', uuid, parentUuid: parent, isSidechain: true }
              : kind === 2
                ? { type: 'progress', uuid, parentUuid: parent }
                : {
                    type: n % 2 ? 'assistant' : 'user',
                    uuid,
                    parentUuid: parent,
                    // Text that names other rows' ids, quoted as JSON would be.
                    message: { content: `see "uuid":"${uuids[0] ?? ''}" \\" ${'x'.repeat(random(200))}` },
                  },
        )
        uuids.push(uuid)
      }
      const file = path.join(dir, `r${round}.jsonl`)
      fs.writeFileSync(file, records.map((row) => JSON.stringify(row)).join('\n') + '\n')
      for (const tip of [uuids[random(40)]!, uuids[random(40)]!, id(999_999)])
        expect(await ancestry.descendsFrom(file, tip)).toBe(referenceDescends(records, tip))
    }
  })

  it('refuses a candidate that never names the tip by a byte search, without parsing a row', async () => {
    const dir = path.join(home, 'budget')
    fs.mkdirSync(dir, { recursive: true })
    const rows: object[] = []
    let parent: string | null = null
    for (let n = 0; n < 4_000; n++) {
      rows.push({
        type: n % 2 ? 'assistant' : 'user',
        uuid: id(n),
        parentUuid: parent,
        message: { content: 'y'.repeat(2_000) },
      })
      parent = id(n)
    }
    const unrelated = path.join(dir, 'unrelated.jsonl')
    fs.writeFileSync(unrelated, rows.map((row) => JSON.stringify(row)).join('\n') + '\n')
    const size = fs.statSync(unrelated).size
    const counters = ancestry.ancestryProofCounters
    counters.bytesRead = counters.rowsParsed = 0
    expect(await ancestry.descendsFrom(unrelated, SESSION)).toBe(false)
    expect(counters.rowsParsed).toBe(0)
    expect(counters.bytesRead).toBeLessThanOrEqual(size + 64 * 36)
    // The same file and tip again: nothing is read.
    counters.bytesRead = counters.rowsParsed = 0
    expect(await ancestry.descendsFrom(unrelated, SESSION)).toBe(false)
    expect(counters).toMatchObject({ bytesRead: 0, rowsParsed: 0 })
    // A continuation that names the tip near its end is proven from its last window.
    counters.bytesRead = counters.rowsParsed = 0
    expect(await ancestry.descendsFrom(unrelated, id(3_990))).toBe(true)
    expect(counters.rowsParsed).toBeLessThanOrEqual((4 * 1024 * 1024) / 2_000)
    expect(counters.bytesRead).toBeLessThanOrEqual(2 * 4 * 1024 * 1024)
  })

  it('cannot prove ancestry from identical invalid or empty UUIDs', async () => {
    const helpers = await freshHelpers()
    const settingsDir = path.join(home, 'settings')
    const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(dir, { recursive: true })
    for (const uuid of ['', 'not-a-uuid']) {
      for (const [index, id] of ['base', 'newest'].entries()) {
        const file = path.join(dir, `${id}.jsonl`)
        fs.writeFileSync(file, JSON.stringify({ type: 'user', uuid }) + '\n')
        fs.utimesSync(file, 100 + index, 100 + index)
      }
      expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBeNull()
    }
  })

  it('uses transcript ancestry independently of nested metadata', async () => {
    for (const kind of ['nested UUID', 'nested timestamp', 'shared transcript']) {
      const helpers = await freshHelpers()
      const { SESSIONS_BASE } = await import('./session-paths')
      const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
      const dir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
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
      expect(await helpers.resolveNewestInChain(settingsDir, 'base')).toBe(
        kind === 'shared transcript' ? 'newest' : null,
      )
    }
  })
  const OTHER = '8a07ae2d-9d0f-4c1e-9a55-000000000002'

  it('does not hand out another token settings dir for a known conversation id', async () => {
    const helpers = await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
    fs.mkdirSync(settingsDir, { recursive: true })
    const slugDir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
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
    const { SESSIONS_BASE } = await import('./session-paths')
    const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-C_Projects_app`, SESSION)
    const slugDir = path.join(home, '.claude', 'projects', computeProjectSlug(settingsDir))
    fs.mkdirSync(slugDir, { recursive: true })
    const jsonl = path.join(slugDir, `${CONV}.jsonl`)
    fs.writeFileSync(jsonl, '{"type":"user","uuid":"u1","message":{"role":"user","content":"hi"}}\n')
    expect(await archive.archiveTranscript(jsonl, CONV)).toBe(true)
    fs.rmSync(slugDir, { recursive: true, force: true })

    expect(await helpers.findOrRecreateSettingsDir(CONV, OTHER)).toBeNull()
    expect(fs.existsSync(jsonl)).toBe(false)
    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
  })

  it('matches the token segment only', async () => {
    await freshHelpers()
    const { SESSIONS_BASE } = await import('./session-paths')
    const mine = computeProjectSlug(path.join(SESSIONS_BASE, `${TOKEN}-C_x`, SESSION))
    const bare = computeProjectSlug(path.join(SESSIONS_BASE, TOKEN, SESSION))
    const legacy = computeProjectSlug(path.join(SESSIONS_BASE, `${TOKEN.replace(/-/g, '_')}_C_x`, SESSION))
    const owner = await projectOwner(SESSIONS_BASE, TOKEN)
    expect(owner.owns(mine)).toBe(true)
    expect(owner.owns(bare)).toBe(true)
    expect(owner.owns(legacy)).toBe(true)
    expect((await projectOwner(SESSIONS_BASE, OTHER)).owns(mine)).toBe(false)
    expect((await projectOwner(SESSIONS_BASE, '')).owns(mine)).toBe(false)
    const unrelated = computeProjectSlug(path.join(SESSIONS_BASE, OTHER, TOKEN, SESSION))
    expect(owner.owns(unrelated)).toBe(false)
  })
})
