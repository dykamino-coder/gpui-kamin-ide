// Same polyfill as the entry point: session-core reaches the streaming proxy.
import 'reflect-metadata'

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * Deleting a conversation removes everything the server keeps of it in the
 * shared Claude home, not only `<id>.jsonl`: field report after a deletion
 * found `<id>.jsonl.bak-<ts>-tail-<n>` (a repair backup with the
 * conversation's content) and an empty `session-env/<id>` left behind. Real
 * file system and deletion path; only the home and data directories are
 * temporary.
 */

const holder = vi.hoisted(() => ({ dataDir: '' }))
vi.mock('../stats/database/lifecycle', () => ({ getDataDir: () => holder.dataDir }))

const CONV = '11111111-2222-3333-4444-555555555555'
const OTHER = '11111111-9999-3333-4444-555555555555'
const TOKEN = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'

let home = ''
let envBefore: { HOME?: string; USERPROFILE?: string } = {}

const claude = (...parts: string[]) => path.join(home, '.claude', ...parts)
const write = (file: string, text: string) => {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text)
}
const historyLine = (sessionId: string, display: string, hash?: string) =>
  JSON.stringify({
    display,
    pastedContents: hash ? { '1': { id: 1, type: 'text', contentHash: hash } } : {},
    timestamp: 1,
    project: '/p',
    sessionId,
  })

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'conversation-traces-'))
  holder.dataDir = path.join(home, 'data')
  envBefore = { HOME: process.env.HOME, USERPROFILE: process.env.USERPROFILE }
  process.env.HOME = home
  process.env.USERPROFILE = home
  vi.resetModules()
})

afterEach(() => {
  vi.restoreAllMocks()
  if (envBefore.HOME === undefined) delete process.env.HOME
  else process.env.HOME = envBefore.HOME
  if (envBefore.USERPROFILE === undefined) delete process.env.USERPROFILE
  else process.env.USERPROFILE = envBefore.USERPROFILE
  fs.rmSync(home, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
})

describe('conversation deletion is complete in the Claude home', { timeout: 0 }, () => {
  it('removes backups, subagent files, session-env, its team and its prompts; keeps every other conversation', async () => {
    const settingsDir = claude('bridge-sessions', TOKEN, 'sess-1')
    fs.mkdirSync(settingsDir, { recursive: true })
    const slugDir = claude('projects', path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
    write(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    write(path.join(slugDir, `${CONV}.jsonl.bak-1796295379931-tail-42`), '{"type":"user","uuid":"u0"}\n')
    write(path.join(slugDir, `${CONV}.jsonl.navigation-state.records`), '{}')
    write(path.join(slugDir, CONV, 'subagents', 'agent-a.jsonl'), '{}\n')
    write(path.join(slugDir, `${OTHER}.jsonl`), '{"type":"user","uuid":"o1"}\n')
    write(path.join(slugDir, `${OTHER}.jsonl.bak-1-tail-2`), '{}\n')
    fs.mkdirSync(claude('session-env', CONV), { recursive: true })
    fs.mkdirSync(claude('session-env', OTHER), { recursive: true })
    // Both conversations start with the same 8 characters: only the team the
    // deleted conversation leads goes.
    write(claude('teams', 'session-11111111', 'config.json'), JSON.stringify({ leadSessionId: CONV }))
    write(claude('tasks', 'session-11111111', '.session-list'), 'session-11111111')
    write(claude('teams', 'session-22222222', 'config.json'), JSON.stringify({ leadSessionId: OTHER }))
    write(claude('paste-cache', 'aaaaaaaa11.txt'), 'pasted into the deleted conversation')
    write(claude('paste-cache', 'bbbbbbbb22.txt'), 'pasted into both')
    write(claude('paste-cache', 'cccccccc33.txt'), 'pasted elsewhere')
    const kept = [
      historyLine(OTHER, `mentions ${CONV} but belongs to another conversation`, 'bbbbbbbb22'),
      historyLine(OTHER, 'other', 'cccccccc33'),
    ]
    write(
      claude('history.jsonl'),
      [
        historyLine(CONV, 'secret prompt', 'aaaaaaaa11'),
        kept[0],
        historyLine(CONV, 'second secret', 'bbbbbbbb22'),
        kept[1],
        '',
      ].join('\n'),
    )

    const data = (name: string) => path.join(holder.dataDir, name)
    const at = '2026-12-08T00:00:00.000Z'
    write(data('model-selection.json'), JSON.stringify({ [CONV]: { model: 'm', at }, [OTHER]: { model: 'm', at } }))
    write(
      data('effort-selection.json'),
      JSON.stringify({ [CONV]: { effort: 'high', at }, [OTHER]: { effort: 'high', at } }),
    )
    write(data('model-switch-notes.json'), JSON.stringify({ [CONV]: ['switched'], [OTHER]: ['switched'] }))

    const { deleteSessionByConversationId } = await import('./session-core')
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)

    for (const store of ['model-selection.json', 'effort-selection.json', 'model-switch-notes.json'])
      expect(Object.keys(JSON.parse(fs.readFileSync(data(store), 'utf8')))).toEqual([OTHER])
    expect(fs.readdirSync(slugDir).sort()).toEqual([`${OTHER}.jsonl`, `${OTHER}.jsonl.bak-1-tail-2`])
    expect(fs.existsSync(claude('session-env', CONV))).toBe(false)
    expect(fs.existsSync(claude('session-env', OTHER))).toBe(true)
    expect(fs.existsSync(claude('teams', 'session-11111111'))).toBe(false)
    expect(fs.existsSync(claude('tasks', 'session-11111111'))).toBe(false)
    expect(fs.existsSync(claude('teams', 'session-22222222'))).toBe(true)
    expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).toBe([...kept, ''].join('\n'))
    expect(fs.readdirSync(claude('paste-cache')).sort()).toEqual(['bbbbbbbb22.txt', 'cccccccc33.txt'])
    expect(fs.existsSync(settingsDir)).toBe(false)
  })

  it('finds a conversation whose session path is long enough for the CLI to hash its project slug', async () => {
    // The CLI cuts a slug over 200 characters and appends a hash; a deletion
    // looking for the uncut slug answered "not found" while the transcript
    // stayed (live UI check, a workspace under a long home path).
    const settingsDir = claude('bridge-sessions', `${TOKEN}-${'w'.repeat(80)}`, 'b'.repeat(64))
    fs.mkdirSync(settingsDir, { recursive: true })
    const { computeProjectSlug } = await import('../conversation/native-paths')
    const slug = computeProjectSlug(settingsDir)
    expect(slug).not.toBe(path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
    const slugDir = claude('projects', slug)
    write(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    write(path.join(slugDir, `${OTHER}.jsonl`), '{"type":"user","uuid":"o1"}\n')

    const { deleteSessionByConversationId } = await import('./session-core')
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)

    expect(fs.readdirSync(slugDir)).toEqual([`${OTHER}.jsonl`])
    expect(fs.existsSync(settingsDir)).toBe(false)
  })

  it('removes the slug directory a deleted conversation leaves empty', async () => {
    const settingsDir = claude('bridge-sessions', TOKEN, 'sess-2')
    fs.mkdirSync(settingsDir, { recursive: true })
    const slugDir = claude('projects', path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
    write(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    write(path.join(slugDir, `${CONV}.jsonl.bak-1-tail-1`), '{}\n')
    const { deleteSessionByConversationId } = await import('./session-core')
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expect(fs.existsSync(slugDir)).toBe(false)
  })

  it("rewrites the prompt history only under the CLI's own lock, waiting for a holder", async () => {
    const file = claude('history.jsonl')
    write(file, [historyLine(CONV, 'secret'), historyLine(OTHER, 'kept'), ''].join('\n'))
    // A CLI flushing its prompts holds the lock and appends meanwhile.
    fs.mkdirSync(`${file}.lock`)
    const appended = historyLine(OTHER, 'appended by the lock holder')
    setTimeout(() => {
      fs.appendFileSync(file, `${appended}\n`)
      fs.rmdirSync(`${file}.lock`)
    }, 300)
    const { purgePromptHistory } = await import('./conversation-traces')
    await purgePromptHistory([CONV])
    expect(fs.readFileSync(file, 'utf8')).toBe([historyLine(OTHER, 'kept'), appended, ''].join('\n'))
    expect(fs.existsSync(`${file}.lock`)).toBe(false)
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.deleting'))).toEqual([])
  })

  it('takes over a lock its dead holder left behind', async () => {
    const file = claude('history.jsonl')
    write(file, [historyLine(CONV, 'secret'), ''].join('\n'))
    fs.mkdirSync(`${file}.lock`)
    const old = new Date(Date.now() - 60_000)
    fs.utimesSync(`${file}.lock`, old, old)
    const { purgePromptHistory } = await import('./conversation-traces')
    await purgePromptHistory([CONV])
    expect(fs.readFileSync(file, 'utf8')).toBe('')
    expect(fs.existsSync(`${file}.lock`)).toBe(false)
  })
})

describe('a deletion that fails part-way is finished by its repeat', () => {
  function seed() {
    const settingsDir = claude('bridge-sessions', TOKEN, 'sess-3')
    fs.mkdirSync(settingsDir, { recursive: true })
    write(path.join(settingsDir, 'settings.json'), '{}')
    const slugDir = claude('projects', path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
    const jsonl = path.join(slugDir, `${CONV}.jsonl`)
    write(jsonl, '{"type":"user","uuid":"u1"}\n')
    write(`${jsonl}.bak-1-tail-1`, '{}\n')
    fs.mkdirSync(claude('session-env', CONV), { recursive: true })
    write(claude('history.jsonl'), [historyLine(CONV, 'secret'), ''].join('\n'))
    return { settingsDir, slugDir, jsonl }
  }

  function expectGone({ settingsDir, slugDir }: { settingsDir: string; slugDir: string }) {
    expect(fs.existsSync(settingsDir)).toBe(false)
    expect(fs.existsSync(slugDir)).toBe(false)
    expect(fs.existsSync(claude('session-env', CONV))).toBe(false)
    expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).toBe('')
  }

  it('after a trace that could not be removed (a file held open on Windows)', async () => {
    const files = seed()
    const fsp = (await import('node:fs/promises')).default
    const rm = fsp.rm.bind(fsp)
    let refused = false
    vi.spyOn(fsp, 'rm').mockImplementation(async (target, options) => {
      if (!refused && String(target).includes('session-env')) {
        refused = true
        throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' })
      }
      return rm(target, options)
    })
    const { deleteSessionByConversationId } = await import('./session-core')
    await expect(deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toThrow('EBUSY')
    // Nothing that finds the conversation went before the failed step.
    expect(fs.existsSync(files.jsonl)).toBe(true)
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expectGone(files)
  })

  it('after the transcript went and the session directory could not be emptied', async () => {
    const files = seed()
    const rmSync = fs.rmSync.bind(fs)
    let refused = false
    vi.spyOn(fs, 'rmSync').mockImplementation((target, options) => {
      if (!refused && String(target).endsWith('settings.json')) {
        refused = true
        throw Object.assign(new Error('EPERM: operation not permitted'), { code: 'EPERM' })
      }
      return rmSync(target, options)
    })
    const { deleteSessionByConversationId } = await import('./session-core')
    await expect(deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toThrow('EPERM')
    expect(fs.existsSync(files.jsonl)).toBe(false)
    // The deletion mark still names the conversation in its directory.
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expectGone(files)
  })

  it('keeps the prompt history when an engine keeps its copy', async () => {
    const files = seed()
    const { engineDrivers } = await import('./engine-drivers')
    const driver = engineDrivers()[0]!
    const forget = driver.forgetNative
    driver.forgetNative = async () => {
      const { ConversationDeletionError } = await import('./deletion-error')
      throw new ConversationDeletionError('engine', 'engine home busy')
    }
    const { deleteSessionByConversationId } = await import('./session-core')
    try {
      await expect(deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toThrow('engine home busy')
    } finally {
      driver.forgetNative = forget
    }
    expect(fs.readFileSync(claude('history.jsonl'), 'utf8')).toBe(`${historyLine(CONV, 'secret')}\n`)
    expect(fs.existsSync(claude('session-env', CONV))).toBe(true)
    await deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expectGone(files)
  })
})

describe('the chat being deleted is open', () => {
  async function liveSession(teardown: boolean) {
    const settingsDir = claude('bridge-sessions', TOKEN, 'sess-4')
    fs.mkdirSync(settingsDir, { recursive: true })
    const slugDir = claude('projects', path.resolve(settingsDir).replace(/[^a-zA-Z0-9]/g, '-'))
    write(path.join(slugDir, `${CONV}.jsonl`), '{"type":"user","uuid":"u1"}\n')
    const core = await import('./session-core')
    const session = {
      id: 'live-1',
      tokenId: TOKEN,
      cliConversationId: CONV,
      teardown: teardown ? { startedAt: Date.now(), timer: null, finalized: false } : undefined,
    }
    core.sessions.set(session.id, session as never)
    return { core, settingsDir }
  }

  it('waits for a chat that is ending, then deletes', async () => {
    const { core, settingsDir } = await liveSession(true)
    setTimeout(() => core.sessions.delete('live-1'), 300)
    await core.deleteSessionByConversationId(CONV, 'owner', TOKEN)
    expect(fs.existsSync(settingsDir)).toBe(false)
  })

  it('refuses a chat nobody ends, as `active`, and keeps everything', async () => {
    const { core, settingsDir } = await liveSession(false)
    try {
      await expect(core.deleteSessionByConversationId(CONV, 'owner', TOKEN)).rejects.toMatchObject({
        code: 'active',
      })
    } finally {
      core.sessions.delete('live-1')
    }
    expect(fs.existsSync(settingsDir)).toBe(true)
  }, 10_000)
})
