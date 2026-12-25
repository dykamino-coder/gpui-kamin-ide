import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createResourceBudget } from '@kamin/bridge-contracts/component-limits'
import { listWorkspaceSkills } from '../mcp/tools/workspace-skills'
import { publishSync } from '../sync/sync-publication'
import { syncUserData } from '../sync/sync-client'
import type { SyncUserData } from '../../shared/sync-types'
import { scanAgents } from './agents'
import { scanSkills } from './skills'
import { copyComponent, setComponentEnabled } from './user-components'

vi.mock('../sync/sync-publication', () => ({ publishSync: vi.fn(), syncTarget: vi.fn(), resetSyncTimers: vi.fn() }))

let home = ''
const at = (relative: string) => path.join(home, relative)
function put(relative: string, text: string): void {
  fs.mkdirSync(path.dirname(at(relative)), { recursive: true })
  fs.writeFileSync(at(relative), text)
}
const filesIn = (folder: string) => Object.fromEntries(
  fs.readdirSync(at(folder), { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name)).sort().map((file) => [file, fs.readFileSync(file, 'utf8')]))

/** What an upload to the server holds. */
async function uploaded(): Promise<SyncUserData> {
  void syncUserData('http://127.0.0.1', 'token')
  const request = vi.mocked(publishSync).mock.lastCall![1]
  return await request.collect(createResourceBudget() as never) as SyncUserData
}
const listed = async () => [...await scanSkills(null), ...await scanAgents(null, [])]
  .map(({ name, description, from, enabled }) => [name, description, from, enabled !== false])
const told = async () => JSON.parse((await listWorkspaceSkills({})).content[0]!.text as string).skills
  .map((row: { name: string; description: string }) => [row.name, row.description])

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'bridge-user-components-'))
  vi.spyOn(os, 'homedir').mockReturnValue(home)
  put('.claude/skills/deploy/SKILL.md', '---\ndescription: Theirs\n---\nDeploy')
  put('.claude/skills/deploy/steps.md', 'one')
  put('.claude/commands/git/push.md', 'Push')
  put('.claude/agents/scout.md', '---\nname: scout\ndescription: Looks\n---\n')
  put('.claude/rules/style.md', 'Short lines')
})
afterEach(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

it('joins both folders in the lists, in the catalog of a chat and in the upload', async () => {
  put('.kbridge/skills/deploy/SKILL.md', '---\ndescription: Mine\n---\nDeploy')
  put('.kbridge/agents/writer/AGENT.md', '---\nname: writer\n---\n')
  put('.kbridge/rules/tone.md', 'Be kind')
  expect(await listed()).toEqual([
    ['deploy', 'Mine', 'bridge', true],
    ['git/push', 'Push', 'claude', true],
    ['scout', 'Looks', 'claude', true],
  ])
  expect(await told()).toEqual([['deploy', 'Mine']])
  const data = await uploaded()
  expect(Object.keys(data.skills)).toEqual(['deploy/SKILL.md'])
  expect(data.skills['deploy/SKILL.md']).toContain('Mine')
  expect(data.componentSources!['skills/deploy/SKILL.md']).toBe(at('.kbridge/skills/deploy/SKILL.md'))
  expect(Object.keys(data.agents)).toEqual(['scout.md', 'writer/AGENT.md'])
  expect(Object.keys(data.commands)).toEqual(['git/push.md'])
  expect(Object.keys(data.rules!)).toEqual(['style.md', 'tone.md'])
})

it('sends nothing of what is off, and changes no file of Claude Code', async () => {
  const before = filesIn('.claude')
  const files = ['skills/deploy/SKILL.md', 'commands/git/push.md', 'agents/scout.md'].map((name) => at(`.claude/${name}`))
  for (const file of files) setComponentEnabled(file, false)
  expect((await listed()).map((row) => row[3])).toEqual([false, false, false])
  expect(await told()).toEqual([])
  expect(await uploaded()).toMatchObject({ skills: {}, commands: {}, agents: {} })
  for (const file of files) setComponentEnabled(file, true)
  expect(Object.keys((await uploaded()).commands)).toEqual(['git/push.md'])
  expect(filesIn('.claude')).toEqual(before)
})

it('uses a copy with all its files, and the original stays off without it', async () => {
  const before = filesIn('.claude')
  await copyComponent(at('.claude/skills/deploy/SKILL.md'))
  await copyComponent(at('.claude/commands/git/push.md'))
  expect(fs.readFileSync(at('.kbridge/skills/deploy/steps.md'), 'utf8')).toBe('one')
  expect((await uploaded()).skills['deploy/steps.md']).toBe('one')
  expect(fs.readdirSync(at('.kbridge')).sort()).toEqual(['commands', 'settings.json', 'skills'])
  put('.kbridge/commands/git/push.md', 'Mine')
  expect((await uploaded()).commands['git/push.md']).toContain('Mine')
  await expect(copyComponent(at('.claude/commands/git/push.md'))).rejects.toThrow('already has')
  fs.rmSync(at('.kbridge/commands/git/push.md'))
  expect((await listed()).slice(0, 2)).toEqual([['deploy', 'Theirs', 'bridge', true], ['git/push', 'Push', 'claude', false]])
  expect(filesIn('.claude')).toEqual(before)
})

it('refuses a file that is not a component of Claude Code', async () => {
  put('.kbridge/skills/own/SKILL.md', 'Mine')
  for (const file of ['.kbridge/skills/own/SKILL.md', '.claude/settings.json', '.claude/skills/../../secret.md']) {
    expect(() => setComponentEnabled(at(file), false)).toThrow('Only')
    await expect(copyComponent(at(file))).rejects.toThrow('Only')
  }
  expect(() => setComponentEnabled(at('.claude/agents/gone.md'), false)).toThrow('no longer')
})
