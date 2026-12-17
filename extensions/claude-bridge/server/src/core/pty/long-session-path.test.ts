import { testDirectorySync } from '../../../test-support/test-directory.mts'
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * A session path whose Claude project-folder name exceeds 200 characters. The
 * CLI then cuts the name at 200 and appends a hash of the path (claude 2.x:
 * `${s.slice(0,200)}-${Math.abs(hash(path)).toString(36)}`). Readers that built
 * the uncut name missed the transcript: after a server restart resume rebuilt a
 * new settings directory named after the hashed folder and the CLI found no
 * conversation there (live check, a workspace under a long home path).
 */

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))
// These tests exercise transcript paths, not settings assembly or the proxy's
// logging transport. Keep their cold import graphs outside each test's clock.
vi.mock('./session-settings', () => import('./session-paths'))
vi.mock('../logging', () => ({ debugLog: vi.fn(), warnLog: vi.fn(), errorLog: vi.fn(), infoLog: vi.fn() }))

const TOKEN = '8a07ae2d-9d0f-4c1e-9a55-000000000001'
const SESSION = '00000000-0000-4000-8000-0000000000aa'
const CONV = '00000000-0000-4000-8000-000000000001'
const ASSISTANT = JSON.stringify({ type: 'assistant', uuid: 'a1', message: { model: 'claude-long-path' } })

/** The CLI's own rule, written out independently of the server's helper. */
function cliProjectFolder(dir: string): string {
  const name = dir.replace(/[^a-zA-Z0-9]/g, '-')
  if (name.length <= 200) return name
  let hash = 0
  for (let i = 0; i < dir.length; i++) hash = ((hash << 5) - hash + dir.charCodeAt(i)) | 0
  return `${name.slice(0, 200)}-${Math.abs(hash).toString(36)}`
}

let root = ''
let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

beforeEach(() => {
  // Deep enough that the folder name passes 200 characters on every OS.
  root = testDirectorySync(path.join(os.tmpdir(), 'long-session-path-'))
  home = path.join(root, 'h'.repeat(40))
  fs.mkdirSync(home, { recursive: true })
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  vi.resetModules()
})

afterEach(() => {
  if (envBefore.HOME === undefined) delete process.env.HOME
  else process.env.HOME = envBefore.HOME
  if (envBefore.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = envBefore.USERPROFILE
  fs.rmSync(root, { recursive: true, force: true })
})

function hideTokenInSlug(): void {
  home = path.join(root, 'h'.repeat(Math.max(1, 201 - root.length)))
  process.env.HOME = home
  process.env.USERPROFILE = home
}

/** A settings directory exactly as the server lays it out, with the CLI's transcript. */
async function seed(): Promise<{ settingsDir: string; folder: string; jsonl: string }> {
  const { SESSIONS_BASE } = await import('./session-settings')
  const settingsDir = path.join(SESSIONS_BASE, `${TOKEN}-${'w'.repeat(80)}`, SESSION)
  fs.mkdirSync(settingsDir, { recursive: true })
  const folder = cliProjectFolder(path.resolve(settingsDir))
  expect(folder).not.toBe(path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
  const jsonl = path.join(home, '.claude', 'projects', folder, `${CONV}.jsonl`)
  fs.mkdirSync(path.dirname(jsonl), { recursive: true })
  fs.writeFileSync(jsonl, `{"type":"user","uuid":"u1"}\n${ASSISTANT}\n`)
  return { settingsDir, folder, jsonl }
}

describe('a session path whose project folder name the CLI hashes', () => {
  it('resume after a restart finds the existing settings directory and its transcript', async () => {
    const { settingsDir } = await seed()
    const helpers = await import('./session-resume-helpers')
    const { SESSIONS_BASE } = await import('./session-settings')

    expect(await helpers.findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
    // No settings directory was invented next to the real one.
    expect(fs.readdirSync(SESSIONS_BASE)).toEqual([`${TOKEN}-${'w'.repeat(80)}`])
    expect(helpers.lastModelForResume(settingsDir, CONV)).toBe('claude-long-path')
  })

  it('uses surviving settings when even the owner id was cut off, including archive recovery', async () => {
    hideTokenInSlug()
    const { settingsDir, folder, jsonl } = await seed()
    expect(folder).not.toContain(TOKEN)
    const { findOrRecreateSettingsDir } = await import('./session-resume-helpers')
    const other = '8a07ae2d-9d0f-4c1e-9a55-000000000002'
    fs.mkdirSync(settingsDir.replace(TOKEN, other), { recursive: true })
    expect(await findOrRecreateSettingsDir(CONV, other)).toBeNull()
    expect(await findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
    fs.unlinkSync(jsonl)
    expect(await findOrRecreateSettingsDir(CONV, other)).toBeNull()
    expect(fs.existsSync(jsonl)).toBe(false)
    expect(await findOrRecreateSettingsDir(CONV, TOKEN)).toBe(settingsDir)
    expect(fs.readFileSync(jsonl, 'utf8')).toContain(ASSISTANT)
  })

  it('refuses a hashed folder shared by two settings directories', async () => {
    hideTokenInSlug()
    const { SESSIONS_BASE } = await import('./session-settings')
    const { projectOwner } = await import('../conversation/project-owner')
    // These pairs have identical character sums under the CLI's base-31 hash.
    const first = path.join(SESSIONS_BASE, TOKEN, 'Aa')
    const second = path.join(SESSIONS_BASE, TOKEN, 'BB')
    fs.mkdirSync(first, { recursive: true })
    fs.mkdirSync(second, { recursive: true })
    const folder = cliProjectFolder(first)
    expect(cliProjectFolder(second)).toBe(folder)
    const owner = await projectOwner(SESSIONS_BASE, TOKEN)
    expect(owner.owns(folder)).toBe(false)
    expect(await owner.settingsDir(folder)).toBeNull()
  })

  it('a settings directory that is gone is not rebuilt under a name the CLI would not use', async () => {
    const { settingsDir } = await seed()
    fs.rmSync(settingsDir, { recursive: true })
    const helpers = await import('./session-resume-helpers')
    const rebuilt = await helpers.findOrRecreateSettingsDir(CONV, TOKEN)
    if (rebuilt !== null)
      expect(cliProjectFolder(path.resolve(rebuilt))).toBe(cliProjectFolder(path.resolve(settingsDir)))
  })

  it('the transcript is archived when the session ends', async () => {
    const { settingsDir, folder } = await seed()
    const archive = await import('./transcript-archive')

    expect(await archive.archiveTranscriptForSession(settingsDir, CONV)).toBe(true)
    expect(archive.readArchiveMeta(CONV)?.slug).toBe(folder)
  })

  it("the project's session tools list the conversation", async () => {
    const { settingsDir } = await seed()
    const { resolveScope, listTranscripts } = await import('../project-sessions/scope')
    const { SESSIONS_BASE } = await import('./session-settings')
    const ctx = {
      tokenId: TOKEN,
      cwd: 'w'.repeat(80),
      settingsDir,
      selfIds: [],
      live: [],
      sessionsBase: SESSIONS_BASE,
      projectsDir: path.join(home, '.claude', 'projects'),
      archiveRoot: null,
      sanitizeDirName: (cwd: string) => cwd,
    }

    expect(listTranscripts(ctx, resolveScope(ctx), false).map((t) => t.conversationId)).toEqual([CONV])
  })
})
