import { describe, it, expect, afterEach } from 'vitest'
import fsp from 'node:fs/promises'
import { mkdtempSync, writeFileSync, rmSync, utimesSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { JsonlWatcher, type TranscriptSwitchReason } from './jsonl-watcher'
import { partsOf } from './jsonl-watcher.test-support'
import { CompactionScanner } from './compaction-scanner'
import type { JsonlEntry, JsonlStatus } from '@kamin/bridge-contracts/jsonl-types'

/** INC-2026-0102: an inline `/resume <id>` writes nothing to the resumed
 *  transcript, so discovery (newer file, born after the PTY) never selects it.
 *  The CLI reports the new identity only through SessionStart (source
 *  `resume`); the watcher must follow that report and nothing else. */
describe('JsonlWatcher — explicit resume handoff', () => {
  const dirs: string[] = []
  const watchers: JsonlWatcher[] = []
  afterEach(() => {
    for (const w of watchers.splice(0)) w.stop()
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true })
  })

  const RESUMED = '11111111-2222-4333-8444-555555555555'
  const CLEARED = '99999999-8888-4777-8666-555555555555'
  const rec = (o: unknown): string => `${JSON.stringify(o)}\n`
  const user = (uuid: string, text: string) =>
    rec({ type: 'user', uuid, timestamp: '2026-11-17T07:00:00.000Z', message: { role: 'user', content: text } })

  function setup() {
    const dir = mkdtempSync(join(tmpdir(), 'jsonl-resume-'))
    dirs.push(dir)
    const resumed = join(dir, `${RESUMED}.jsonl`)
    const cleared = join(dir, `${CLEARED}.jsonl`)
    writeFileSync(resumed, user('0000001b-0000-4000-8000-000000000001', 'history of the resumed chat'))
    // The resumed file is older and untouched by the resume itself.
    utimesSync(resumed, new Date(1000), new Date(1000))
    writeFileSync(cleared, user('0000000c-0000-4000-8000-000000000001', '/clear'))
    const entries: JsonlEntry[] = []
    const statuses: JsonlStatus[] = []
    const ids: Array<[string, TranscriptSwitchReason | undefined]> = []
    const w = new JsonlWatcher(
      Date.now(),
      (batch) => {
        entries.push(...batch)
        return true
      },
      (s) => {
        statuses.push(s)
      },
      undefined,
      undefined,
      (id, reason) => ids.push([id, reason]),
    )
    watchers.push(w)
    partsOf(w).at.filePath = cleared
    return { dir, resumed, cleared, entries, statuses, ids, w }
  }

  it('switches to the resumed transcript and replays its history', async () => {
    const { resumed, entries, statuses, ids, w } = setup()
    w.replayAll()
    await expect.poll(() => statuses.some((s) => s.replayComplete), { timeout: 5000 }).toBe(true)
    entries.length = 0
    statuses.length = 0

    expect(w.adoptResumedTranscript(RESUMED)).toBe(true)
    expect(w.getFilePath()).toBe(resumed)
    expect(ids).toEqual([[RESUMED, 'resume']])
    // The client is told to drop the cleared view and receives the old history.
    expect(statuses[0]).toMatchObject({ status: 'watching', filePath: resumed, compacted: true })
    await expect
      .poll(() => entries.some((e) => e.uuid === '0000001b-0000-4000-8000-000000000001'), { timeout: 5000 })
      .toBe(true)
  })

  it('ignores ids that are not transcripts of this project', () => {
    const { cleared, ids, w } = setup()
    expect(w.adoptResumedTranscript('../escape')).toBe(false)
    expect(w.adoptResumedTranscript('aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee')).toBe(false)
    expect(w.adoptResumedTranscript(CLEARED)).toBe(false)
    expect(w.getFilePath()).toBe(cleared)
    expect(ids).toEqual([])
  })

  it('stays on the resumed file when the /clear file is discovered only after the resume', async () => {
    // Live order on 6.3.189: the resume arrived while the watcher still tailed
    // the resumed conversation, and the cleared file was found seconds later.
    const { resumed, cleared, statuses, ids, w } = setup()
    partsOf(w).at.filePath = resumed
    await new Promise((r) => setTimeout(r, 20))
    expect(w.adoptResumedTranscript(RESUMED)).toBe(false)
    const discovered = (file: string) => partsOf(w).succession.discovered(file)
    discovered(cleared)
    expect(w.getFilePath()).toBe(resumed)
    expect(ids).toEqual([])
    expect(statuses).toEqual([])
    // A transcript created after the resume (a later /clear or compaction) is followed.
    await new Promise((r) => setTimeout(r, 20))
    const next = join(dirname(resumed), 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl')
    writeFileSync(next, user('aaaaaaaa-0000-4000-8000-000000000001', '/clear'))
    discovered(next)
    await expect.poll(() => w.getFilePath()).toBe(next)
    expect(ids).toEqual([[basename(next, '.jsonl'), 'separate']])
  })

  it('moves to the chat /clear started when discovery met its file before the hook', async () => {
    // Live on 6.3.274: the chat was opened from the history, the new file was
    // found first, taken for another session's chat and left until its next row.
    const { dir, resumed, ids, w } = setup()
    partsOf(w).at.filePath = resumed
    w.poke({ session_id: RESUMED, source: 'resume' })
    expect(w.getFilePath()).toBe(resumed)
    const next = join(dir, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl')
    writeFileSync(next, user('aaaaaaaa-0000-4000-8000-000000000001', '/clear'))
    partsOf(w).succession.discovered(next)
    await new Promise((r) => setTimeout(r, 100))
    expect(w.getFilePath()).toBe(resumed)
    // The report alone moves the session, before any other row or scan.
    w.poke({ session_id: basename(next, '.jsonl'), source: 'clear' })
    expect(w.getFilePath()).toBe(next)
    expect(ids).toEqual([[basename(next, '.jsonl'), 'separate']])
  })

  // Live on 2.1.354: the hook came first, then the file, then one more row in the
  // chat being left. The old file stayed the newest and the session never moved.
  it('moves to the chat /clear started when its file appears after the hook and the old one is written last', async () => {
    const { dir, cleared, w, ids } = setup()
    w.replayAll()
    const chat = 'cccccccc-dddd-4eee-8fff-000000000001'
    const next = join(dir, `${chat}.jsonl`)
    w.poke({ session_id: chat, source: 'clear' })
    writeFileSync(next, user('00000017-0000-4000-8000-000000000001', '/clear'))
    utimesSync(cleared, new Date(Date.now() + 5000), new Date(Date.now() + 5000))
    const { newer } = partsOf(w).succession
    const scanner = new CompactionScanner()
    const off = scanner.subscribe({
      dir,
      currentFilePath: cleared,
      sessionCreatedAt: 0,
      left: newer.left,
      awaits: newer.awaits,
      onNewer: (file) => partsOf(w).succession.discovered(file),
    })
    await scanner.sweep(dir)
    off()
    await expect.poll(() => w.getFilePath()).toBe(next)
    expect(ids.at(-1)).toEqual([chat, 'separate'])
  })

  it('does not wait for the first row of a chat the CLI said /clear started', async () => {
    const { dir, resumed, ids, w } = setup()
    partsOf(w).at.filePath = resumed
    const chat = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee'
    w.poke({ session_id: chat, source: 'clear' })
    expect(w.getFilePath()).toBe(resumed)
    const next = join(dir, `${chat}.jsonl`)
    writeFileSync(next, '')
    partsOf(w).succession.discovered(next)
    expect(w.getFilePath()).toBe(next)
    expect(ids).toEqual([[chat, 'separate']])
  })

  it('keeps discovery from handing the view back to the newer abandoned file', async () => {
    const { dir, resumed, cleared } = setup()
    const scanner = new CompactionScanner()
    const newer: string[] = []
    const left = new Set<string>([cleared])
    const unsub = scanner.subscribe({
      dir,
      currentFilePath: resumed,
      sessionCreatedAt: 0,
      left,
      onNewer: (p) => newer.push(p),
    })
    try {
      await scanner.sweep()
      await scanner.sweep()
      expect(newer).toEqual([])
      // A later /clear creates a fresh file: discovery still follows it.
      const next = join(dir, 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee.jsonl')
      await fsp.writeFile(next, user('00000017-0000-4000-8000-000000000001', '/clear'))
      await expect
        .poll(async () => {
          await scanner.sweep()
          return newer.includes(next)
        })
        .toBe(true)
      expect(newer).not.toContain(cleared)
    } finally {
      unsub()
    }
  })

  // Live: opening an old chat showed for a second the chat its last /clear had
  // started. That file is newer, but older than the CLI that now runs.
  it('stays on the opened chat when a newer one was there before this CLI started', async () => {
    const { resumed, cleared, ids, w } = setup()
    partsOf(w).at.filePath = resumed
    const found = (file: string) => partsOf(w).succession.discovered(file)
    w.processStartedAt = () => Date.now() + 60_000
    found(cleared)
    await new Promise((resolve) => setTimeout(resolve, 1_300))
    expect(ids).toEqual([])
    // A chat this CLI started before its report arrives is still followed.
    const fresh = join(dirname(cleared), 'cccccccc-8888-4777-8666-555555555555.jsonl')
    writeFileSync(fresh, user('0000000f-0000-4000-8000-000000000001', '/clear'))
    w.processStartedAt = () => Date.now() - 60_000
    found(fresh)
    await expect.poll(() => ids, { timeout: 5000 }).toEqual([['cccccccc-8888-4777-8666-555555555555', 'separate']])
  })

  // Live, CLI 2.1.354: `/branch` writes the new file 0.3-0.5 s before its
  // SessionStart (source `fork`). The view then went back to the old file for
  // 0.1 s, as both begin with the same record.
  it('moves to a branch once its CLI reports it, and neither back nor to a branch made elsewhere', async () => {
    const { dir, resumed, ids, w } = setup()
    partsOf(w).at.filePath = resumed
    const branch = (id: string) => {
      const file = join(dir, `${id}.jsonl`)
      const copied = JSON.parse(user('0000001b-0000-4000-8000-000000000001', 'history of the resumed chat')) as object
      writeFileSync(
        file,
        rec({ ...copied, forkedFrom: { sessionId: RESUMED, messageUuid: '0000001b-0000-4000-8000-000000000001' } }) +
          user('0000001b-0000-4000-8000-000000000002', 'said after the branch'),
      )
      return file
    }
    const settled = () => new Promise((resolve) => setTimeout(resolve, 200))
    w.poke({ session_id: RESUMED, source: 'startup' })
    partsOf(w).succession.discovered(branch('dddddddd-8888-4777-8666-555555555555'))
    const own = 'eeeeeeee-8888-4777-8666-555555555555'
    partsOf(w).succession.discovered(branch(own))
    await settled()
    expect(ids).toEqual([])
    w.poke({ session_id: own, source: 'fork' })
    await expect.poll(() => ids, { timeout: 5000 }).toEqual([[own, 'separate']])
    partsOf(w).succession.discovered(resumed)
    await settled()
    expect(ids).toEqual([[own, 'separate']])
  })

  // Live, 1.1.7: opening the chat a branch was made of turned into the branch
  // 57 ms later, before its CLI reported anything. A reopened branch turned into
  // the original the same way, and what was said in it went there.
  it.each(['original', 'branch'])('stays on the %s when both chats are opened again', async (opened) => {
    const { dir, resumed, ids, w } = setup()
    const branch = join(dir, 'dddddddd-8888-4777-8666-555555555555.jsonl')
    const uuid = '0000001b-0000-4000-8000-000000000001'
    const row = { type: 'user', uuid, message: { role: 'user', content: 'history of the resumed chat' } }
    writeFileSync(branch, rec({ ...row, forkedFrom: { sessionId: RESUMED, messageUuid: uuid } }))
    const [own, other] = opened === 'branch' ? [branch, resumed] : [resumed, branch]
    partsOf(w).at.filePath = own
    w.processStartedAt = () => Date.now() + 60_000
    partsOf(w).succession.discovered(other)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(ids).toEqual([])
    // A restored transcript can be younger than the CLI: the branch mark tells.
    w.processStartedAt = () => undefined
    partsOf(w).succession.newer.left.clear()
    partsOf(w).succession.discovered(other)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(ids.filter(([, reason]) => reason === 'continued')).toEqual([])
  })

  // Copies of copies carry the mark of the branch between: only the age tells.
  it('stays on an opened chat whose history an older chat repeats', async () => {
    const { dir, resumed, ids, w } = setup()
    const own = join(dir, 'dddddddd-8888-4777-8666-555555555555.jsonl')
    const uuid = '0000001b-0000-4000-8000-000000000001'
    writeFileSync(own, user(uuid, 'history of the resumed chat') + user('0000001b-0000-4000-8000-000000000002', 'more'))
    partsOf(w).at.filePath = own
    w.processStartedAt = () => Date.now() + 60_000
    partsOf(w).succession.discovered(resumed)
    await new Promise((resolve) => setTimeout(resolve, 200))
    expect(ids).toEqual([])
  })
})
