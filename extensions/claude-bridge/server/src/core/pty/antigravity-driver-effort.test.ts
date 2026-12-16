import { h, root } from './antigravity-test-env.test-support'
import { start, exited, write, named } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'

describe('Antigravity model and effort through its driver', { timeout: 30_000 }, () => {
  it('launches with the variant id only, never Claude flags, and its effort is the variant level', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-pro-high',
      '--log-file',
      path.join(cli.session.settingsDir, 'cli-debug.log'),
    ])
    expect(cli.session.effort).toBe('high')
    const { antigravityDriver } = await import('./antigravity-launch')
    // Another engine's level does not move agy's variant on a switch.
    expect(antigravityDriver.switchEffort('max')).toBeUndefined()
    // No hidden Claude effort block on the next message.
    expect((await import('./effort-note')).takeEffortNote(cli.session, 'hello')).toBeNull()
  }, 40000)

  it('runs the requested level of a model named by its family id, and that is the level it shows', async () => {
    // Live: the chat named `gemini-4-neon` with Low; agy got `--model gemini-4-neon`,
    // ran its default `-high` variant on every step, and the chat still read Low.
    const cli = await start({ model: 'fake-pro', effort: 'low' })
    const argv = JSON.parse(fs.readFileSync(path.join(cli.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv.slice(0, 2)).toEqual(['--model', 'fake-pro-low'])
    expect(cli.session).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:model-changed', model: 'fake-pro-low', effort: 'low' }),
    )
  }, 40000)

  it('finalizes the empty chat on the actual PTY exit during a variant restart', async () => {
    const core = await import('./session-core')
    const { session, messages } = await start({ model: 'fake-pro-high' })
    const done = exited(session)
    session.isRestarting = true
    core.destroySession(session.id, 'model_restart')
    await done
    expect(session.teardown?.finalized).toBe(true)
    expect(core.sessions.has(session.id)).toBe(false)
    expect(messages.map((message) => message.type)).not.toContain('session:exit')
  })

  it('switches the effort variant live with /effort and refuses a level the model does not offer', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    await expect(antigravityDriver.changeSettings(cli.session, { effort: 'low' }, write(cli.session))).resolves.toEqual(
      {
        kind: 'applied',
      },
    )
    expect(cli.session).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
    // The CLI itself switched: its model is the variant now.
    await expect
      .poll(() => fs.readFileSync(path.join(cli.session.settingsDir, 'fake-model.txt'), 'utf8'), { timeout: 15000 })
      .toBe('fake-pro-low')
    const refused = await antigravityDriver.changeSettings(cli.session, { effort: 'xhigh' }, write(cli.session))
    expect(refused).toMatchObject({ kind: 'refused', reason: expect.stringContaining('does not offer xhigh') })
    expect(cli.session).toMatchObject({ model: 'fake-pro-low', effort: 'low', state: 'running' })
  }, 40000)

  it('changes neither model nor effort during a turn and keeps the turn running', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('slow\r')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBe('turn')
    const sent = vi.fn(() => true)
    expect(await antigravityDriver.changeSettings(cli.session, { effort: 'low' }, sent)).toMatchObject({
      kind: 'refused',
    })
    expect(await antigravityDriver.changeSettings(cli.session, { model: 'fake-flash' }, sent)).toMatchObject({
      kind: 'refused',
    })
    expect(sent).not.toHaveBeenCalled()
    expect(cli.session).toMatchObject({ model: 'fake-pro-high', effort: 'high', state: 'running' })
    // Between turns a model change is a restart with the new id (agy's live
    // `/model` would save it as the default of the shared home).
    await expect
      .poll(() => fs.existsSync(path.join(cli.session.settingsDir, 'fake-slow.running')), { timeout: 15000 })
      .toBe(true)
    cli.session.pty.write('\x03')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 15000 }).toBeNull()
    expect(await antigravityDriver.changeSettings(cli.session, { model: 'fake-pro-medium' }, sent)).toEqual({
      kind: 'restart',
      model: 'fake-pro-medium',
      effort: 'medium',
    })
    expect(sent).not.toHaveBeenCalled()
  }, 40000)

  it('records a typed /effort in the chat state, as the selector does', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const notify = vi.fn()
    ;(await import('./typed-effort')).applyTypedEffort(cli.session, '/effort medium', notify)
    await expect.poll(() => notify.mock.calls.length, { timeout: 15000 }).toBe(1)
    expect(notify).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'session:model-changed', model: 'fake-pro-medium', effort: 'medium' }),
    )
    expect(cli.session).toMatchObject({ model: 'fake-pro-medium', effort: 'medium' })
    expect(h.models.get(cli.session.cliConversationId!)).toBe('fake-pro-medium')
  }, 40000)

  it('resumes only a written conversation, and with the model last picked in it', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const { antigravityDriver } = await import('./antigravity-launch')
    const id = cli.session.cliConversationId!
    // Named at start, written by the first turn: an empty chat starts afresh.
    expect(antigravityDriver.hasNativeConversation!(cli.session.settingsDir, id)).toBe(false)
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    expect(antigravityDriver.hasNativeConversation!(cli.session.settingsDir, id)).toBe(true)
    h.models.set(id, 'fake-pro-low')
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    const resumed = await start({ resume: cli.session, model: null })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv).toEqual([
      '--model',
      'fake-pro-low',
      '--conversation',
      id,
      '--log-file',
      path.join(resumed.session.settingsDir, 'cli-debug.log'),
    ])
    expect(resumed.session).toMatchObject({ model: 'fake-pro-low', effort: 'low' })
  }, 40000)

  it('keeps the model a chat was started with across a resume that names none', async () => {
    const cli = await start({ model: 'fake-pro-high' })
    await named(cli.session)
    const id = cli.session.cliConversationId!
    // Kept from the first hook: a turn that fails before any answer leaves no row to read.
    expect(h.models.get(id)).toBe('fake-pro-high')
    cli.session.pty.write('hello\r')
    await expect.poll(() => cli.output(), { timeout: 15000 }).toContain('turn-end hello')
    const done = exited(cli.session)
    cli.session.pty.kill()
    await done
    // A chat started before the model was kept: its last answer names the model.
    h.models.delete(id)
    const resumed = await start({ resume: cli.session, model: null })
    const argv = JSON.parse(fs.readFileSync(path.join(resumed.session.settingsDir, 'fake-args.json'), 'utf8'))
    expect(argv.slice(0, 2)).toEqual(['--model', 'fake-pro-high'])
    expect(resumed.session).toMatchObject({ model: 'fake-pro-high', effort: 'high' })
  }, 40000)

  it('repairs earlier imported user turns before agy opens the conversation, without a new delivery', async () => {
    const journal = await import('./antigravity-journal')
    const { wire } = await import('../native-format-map/protobuf')
    const { default: Database } = await import('better-sqlite3')
    type Row = { step_payload: Buffer }
    const dir = path.join(root, 'legacy-import')
    const entry = { type: 'user', uuid: 'legacy', timestamp: '2026-12-01T12:00:00Z', engine: 'codex' }
    const seeded = await journal.antigravityContinuation.seed!(
      { engine: 'antigravity', settingsDir: dir, model: null },
      [{ offset: 0, end: 100, entry: { ...entry, message: { role: 'user', content: 'earlier user text' } } } as never],
      { conversationId: 'legacy', log: '' },
    )
    if (seeded.kind !== 'seeded') throw new Error('not seeded')
    const file = journal.antigravityDatabase(seeded.nativeId)!
    const userInput = (payload: Buffer) => wire(wire(payload).find((field) => field.number === 19)!.value as Buffer)
    const db = new Database(file)
    try {
      // The former writer's text field: deprecated query=1 instead of user_response=2, no marker.
      const payload = Buffer.from((db.prepare('SELECT step_payload FROM steps WHERE idx=0').get() as Row).step_payload)
      payload[payload.indexOf(Buffer.from('earlier user text')) - 2] = 10
      db.prepare('UPDATE steps SET step_payload=? WHERE idx=0').run(payload)
      db.exec('DELETE FROM bridge_import_migrations')
      expect(userInput(payload).map((field) => field.number)).not.toContain(2)
    } finally {
      db.close()
    }
    const resumed = await start({
      resume: { settingsDir: dir, cliConversationId: seeded.nativeId } as unknown as PtySession,
      model: null,
      prompt: false,
    })
    const done = exited(resumed.session)
    resumed.session.pty.kill()
    await done
    const check = new Database(file, { readonly: true })
    try {
      const repaired = userInput(
        (check.prepare('SELECT step_payload FROM steps WHERE idx=0').get() as Row).step_payload,
      )
      expect(repaired.map((field) => field.number)).toEqual([2, 3])
      expect(String(repaired[0]!.value)).toBe('earlier user text')
    } finally {
      check.close()
    }
  }, 40000)
})
