import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { getProjectSyncDir } from '../sync/storage'
import { nextTurnContext } from './codex-session-context'

it('tells an open chat about the first skill of its project with the next message, once', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-codex-context-'))
  vi.stubEnv('BRIDGE_SYNC_BASE', path.join(tmp, 'sync'))
  onTestFinished(() => {
    vi.unstubAllEnvs()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  const bearerHash = 'a1b2c3d4e5f60718'
  const cwd = '/work/proj'
  const settingsDir = path.join(tmp, 'chat')
  fs.mkdirSync(settingsDir)
  const next = () =>
    nextTurnContext(
      { settingsDir, launchConfig: { cwd, bearerHash } } as never,
      { conversationId: () => 'thread', model: 'gpt-test', reasoningEffort: 'high' } as never,
      { models: { known: () => undefined } } as never,
      undefined,
    )
  next()!.delivered()
  expect(next()).toBeNull()
  const skill = path.join(getProjectSyncDir(bearerHash, cwd), 'skills', 'tidy')
  fs.mkdirSync(skill, { recursive: true })
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: tidy\ndescription: Tidies\n---\n')
  const told = next()!
  expect(told.text).toContain('ListWorkspaceSkills')
  told.delivered()
  expect(next()).toBeNull()
})
