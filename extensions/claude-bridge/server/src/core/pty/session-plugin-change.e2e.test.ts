import { chat, knows, port, say, teach } from './session-three-engines.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { listComponentSkills } from './user-components'
import { tokenHash } from '@kamin/bridge-host/sync-namespace'
import { afterEach, expect, it, vi } from 'vitest'
import { endTestSessions } from '../../../test-support/end-sessions'
import { getSession } from './session-core'
import { getSessionPluginDirs } from './session-plugin-args'
import { sessionPolicyChanged } from './session-use'

afterEach(endTestSessions)

async function publish(names: string[], version = 'one', projectPath?: string, userPlugins?: boolean) {
  const plugins = Object.fromEntries(
    names.map((id) => [
      id,
      {
        id,
        name: id,
        manifest: {},
        sourceRoot: '/local',
        skills: { 'read/SKILL.md': version },
      },
    ]),
  )
  const scope = projectPath ? 'project' : 'user'
  const response = await fetch(`http://127.0.0.1:${port}/api/sync/${tokenHash('tok-a')}/${scope}`, {
    method: 'POST',
    headers: { Authorization: 'Bearer tok-a', 'Content-Type': 'application/json' },
    body: JSON.stringify({ projectPath, plugins, userPlugins }),
  })
  expect(response.status).toBe(200)
}

it('restarts a fresh chat with changed startup plugins before its first message, without a false turn', async () => {
  await publish([])
  const client = await chat('claude')
  const id = client.frames.find((f) => f.type === 'session:created')!.sessionId
  const old = getSession(id)!
  const from = client.frames.length
  await publish(['fresh'])
  const started = await client.next((f) => f.type === 'session:restarted' || f.hibernation === 'asleep', 30_000, from)
  expect(started).toMatchObject({ type: 'session:restarted', engine: 'claude' })
  const ready = await client.next((f) => f.hibernation === 'awake', 5000, from)
  const replacement = getSession(ready.sessionId)!
  expect(replacement).not.toBe(old)
  expect(getSessionPluginDirs(replacement.settingsDir)).toHaveLength(1)
  expect(client.frames.slice(from).filter((f) => f.hibernation === 'waking' || f.isWorking)).toEqual([])
  expect(client.frames.slice(from).some((f) => f.type === 'session:submission' && f.id)).toBe(false)
  await teach(client, 'claude', 'first')
  expect(client.frames.slice(from).filter((f) => f.type === 'session:restarted')).toHaveLength(1)
  client.close()
}, 60_000)

it('changes launch plugins between turns, defers for a question and keeps the conversation', async () => {
  const client = await chat('claude')
  await teach(client, 'claude', 'apple')
  const id = client.frames.find((f) => f.type === 'session:created')!.sessionId
  const session = getSession(id)!
  session.pendingElicitations.set('q', {} as never)
  const from = client.frames.length
  await publish(['first', 'second'])
  await client.next((f) => f.pluginsPending === true, 3000, from)
  expect(client.frames.some((f) => f.hibernation)).toBe(false)
  session.pendingElicitations.delete('q')
  sessionPolicyChanged(id)
  const awake = await client.next((f) => f.hibernation === 'awake', 30_000, from)
  expect(client.frames.some((f) => f.hibernation === 'asleep' || f.hibernation === 'waking')).toBe(false)
  await Promise.all([knows(client, 'claude', awake.sessionId, 'apple'), teach(client, 'claude', 'orange')])
  const accepted = client.frames
    .slice(from)
    .filter((f) => f.type === 'session:submission' && (f.state === 'read' || f.state === 'fallback'))
  expect(accepted.map((f) => f.id)).toEqual([expect.stringMatching(/^recall-apple-/), 'teach-orange'])
  const next = getSession(awake.sessionId)!
  const directories = getSessionPluginDirs(next.settingsDir)
  expect(directories).toHaveLength(2)
  for (const directory of directories)
    expect(fs.readFileSync(path.join(directory, 'skills/read/SKILL.md'), 'utf8')).toBe('one')
  await publish(['second', 'first'])
  await publish([], 'one', '/other')
  next.pendingElicitations.set('q', {} as never)
  const changed = client.frames.length
  await publish(['first', 'second'], 'two', '/work/project')
  await client.next((f) => f.pluginsPending === true, 3000, changed)
  await publish([])
  await publish(['second', 'first'], 'one', '/work/project')
  await client.next((f) => f.pluginsPending === false, 3000, changed)
  expect(client.frames.filter((f) => f.type === 'session:restarted')).toHaveLength(1)
  next.pendingElicitations.delete('q')
  await publish([], 'one', '/work/project', true)
  await client.next((f) => f.hibernation === 'awake', 30_000, changed)
  client.close()
}, 60_000)

it.each(['codex', 'antigravity'] as const)(
  'keeps the open %s process and refreshes the plugin skill',
  async (engine) => {
    await publish([])
    const client = await chat(engine)
    const id = client.frames.find((f) => f.type === 'session:created')!.sessionId
    const original = getSession(id)!
    const hasSkill = () => {
      if (engine === 'codex') return listComponentSkills(original).skills.some((skill) => skill.name === 'demo:read')
      const root = path.join(original.settingsDir, '.agents', 'plugins')
      return (
        fs.existsSync(root) &&
        fs.readdirSync(root).some((dir) => fs.existsSync(path.join(root, dir, 'skills', 'read', 'SKILL.md')))
      )
    }
    await teach(client, engine, 'pear')
    expect(hasSkill()).toBe(false)
    const start = await say(client, engine === 'codex' ? '/fake-slow' : 'slow', 'keep-busy')
    if (engine === 'codex') {
      await client.next((f) => f.type === 'streaming:entry', 20_000, start)
    } else {
      await expect
        .poll(() => fs.existsSync(path.join(original.settingsDir, 'fake-slow.running')), { timeout: 20_000 })
        .toBe(true)
    }
    const from = client.frames.length
    await publish(['demo'])
    if (engine === 'codex') {
      expect(hasSkill()).toBe(true)
      expect(client.frames.slice(from).some((f) => f.pluginsPending)).toBe(false)
    } else {
      await client.next((f) => f.pluginsPending === true, 3000, from)
      expect(hasSkill()).toBe(false)
    }
    client.send({ type: 'session:interrupt' })
    if (engine === 'antigravity') await client.next((f) => f.pluginsPending === false, 20_000, from)
    await vi.waitFor(() => expect(hasSkill()).toBe(true), { timeout: 5000 })
    await knows(client, engine, id, 'pear')
    await publish([])
    await vi.waitFor(() => expect(hasSkill()).toBe(false), { timeout: 5000 })
    expect(getSession(id)).toBe(original)
    expect(client.frames.some((f) => f.hibernation)).toBe(false)
  },
  60_000,
)
