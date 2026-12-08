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
  fs.rmSync(home, { recursive: true, force: true })
})

describe('conversation deletion is complete in the Claude home', () => {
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

  it('keeps the prompt history whole when another process appends during the rewrite', async () => {
    const file = claude('history.jsonl')
    const appended = historyLine(OTHER, 'appended meanwhile')
    write(file, [historyLine(CONV, 'secret'), historyLine(OTHER, 'kept'), ''].join('\n'))
    const { purgePromptHistory } = await import('./conversation-traces')
    const original = fs.writeFileSync
    let raced = false
    vi.spyOn(fs, 'writeFileSync').mockImplementation((target, data, options) => {
      // The CLI appends between Bridge's read and its replacement of the file.
      if (!raced && String(target).endsWith('.deleting')) {
        raced = true
        fs.appendFileSync(file, `${appended}\n`)
      }
      original(target, data, options)
    })
    purgePromptHistory([CONV])
    expect(fs.readFileSync(file, 'utf8')).toBe([historyLine(OTHER, 'kept'), appended, ''].join('\n'))
    expect(fs.readdirSync(path.dirname(file)).filter((name) => name.endsWith('.deleting'))).toEqual([])
  })
})
