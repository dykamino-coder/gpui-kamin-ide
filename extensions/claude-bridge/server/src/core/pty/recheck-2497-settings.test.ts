import 'reflect-metadata'
import { expect, it, vi, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { prepareSyncStorage } from '../sync/storage'
import { choiceFile, loadCodexChoice } from './codex-choice'
import { saveCodexChoice, bindCodex } from './codex-bindings'
let root: string
beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'recheck-97-'))
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 4 })
})
const eio = () => Object.assign(new Error('read EIO'), { code: 'EIO' })
it('retry migration after partial recursive copy', () => {
  const from = path.join(root, 'legacy'),
    to = path.join(root, 'new')
  fs.mkdirSync(from)
  for (const name of ['first', 'second']) fs.writeFileSync(path.join(from, name), name)
  const copy = vi.spyOn(fs, 'cpSync').mockImplementationOnce(((src: string, dst: string) => {
    fs.mkdirSync(dst, { recursive: true })
    fs.copyFileSync(path.join(src, 'first'), path.join(dst, 'first'))
    throw eio()
  }) as never)
  expect(() => prepareSyncStorage(to, from)).toThrow(/EIO/)
  copy.mockRestore()
  expect(prepareSyncStorage(to, from)).toBe(to)
  expect(fs.readFileSync(path.join(from, 'second'), 'utf8')).toBe('second')
  expect(fs.readdirSync(to)).toContain('second')
})
it.each(['bad-object', 'bad-json', 'read-error'])('preserve codex choice on a mode edit: %s', (kind) => {
  const s = { settingsDir: root } as import('../types/pty').PtySession
  bindCodex(s, { agent: { conversationId: () => 't1' } } as never)
  const file = choiceFile(root, 't1')
  const raw =
    kind === 'bad-json'
      ? '{"broken'
      : JSON.stringify({ model: 'm', effort: ['high'], context: { prompt: 'important' } })
  fs.writeFileSync(file, raw)
  const apply = vi.fn(() => true)
  if (kind === 'read-error')
    vi.spyOn(fs, 'readFileSync').mockImplementationOnce(() => {
      throw eio()
    })
  const saved = saveCodexChoice(s, { collaborationMode: 'plan' }, apply)
  vi.restoreAllMocks()
  if (kind === 'read-error') {
    expect(saved).toBe(false)
    expect(apply).not.toHaveBeenCalled()
    expect(fs.readFileSync(file, 'utf8')).toBe(raw)
    return
  }
  expect(saved).toBe(true)
  if (kind === 'bad-object') expect(loadCodexChoice(root, 't1')?.model).toBe('m')
  expect(loadCodexChoice(root, 't1')?.collaborationMode).toBe('plan')
  const kept = fs
    .readdirSync(root)
    .filter((n) => n.includes('.unreadable-'))
    .map((n) => fs.readFileSync(path.join(root, n), 'utf8'))
  expect(kept).toEqual([raw])
})
