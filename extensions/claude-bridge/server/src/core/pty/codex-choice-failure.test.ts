import 'reflect-metadata'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, vi } from 'vitest'
import type { PtySession } from '../types/pty'
import { bindCodex } from './codex-bindings'
import type { CodexSessionBinding } from './codex-session-binding'
import { choiceFile } from './codex-choice'
import { codexDriver } from './codex-launch'

vi.mock('../codex/codex-runtime', () => ({ codexRuntime: () => ({ models: { known: () => undefined } }) }))

it('refuses a live model change before altering Codex on a failed preference read and permits retry', async () => {
  const settingsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'choice-'))
  const session = { settingsDir, model: 'old' } as PtySession
  const agent = { conversationId: () => 't', setModel: vi.fn(), setEffort: vi.fn() }
  bindCodex(session, { agent, modelChanged: vi.fn() } as unknown as CodexSessionBinding)
  const file = choiceFile(settingsDir, 't')
  const old = JSON.stringify({ model: 'old', collaborationMode: 'plan' })
  const change = () => codexDriver.changeSettings(session, { model: 'next' }, () => false)
  try {
    fs.writeFileSync(file, old)
    const read = fs.readFileSync
    vi.spyOn(fs, 'readFileSync').mockImplementation(
      new Proxy(read, {
        apply(target, self, args) {
          if (String(args[0]) === file) throw Object.assign(new Error('EIO'), { code: 'EIO' })
          return Reflect.apply(target, self, args)
        },
      }),
    )
    await expect(change()).resolves.toMatchObject({ kind: 'refused', reason: expect.stringMatching(/retry/i) })
    expect(agent.setModel).not.toHaveBeenCalled()
    expect(session.model).toBe('old')
    vi.restoreAllMocks()
    expect(fs.readFileSync(file, 'utf8')).toBe(old)
    await expect(change()).resolves.toEqual({ kind: 'applied' })
    expect(session.model).toBe('next')
    expect(JSON.parse(fs.readFileSync(file, 'utf8'))).toMatchObject({ model: 'next', collaborationMode: 'plan' })
  } finally {
    vi.restoreAllMocks()
    fs.rmSync(settingsDir, { recursive: true, force: true })
  }
})
