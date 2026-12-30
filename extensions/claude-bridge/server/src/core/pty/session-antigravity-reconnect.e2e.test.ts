import {
  Client,
  transcriptFile,
  port,
  hookSettings,
  success,
  upload,
  chat,
} from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it('isolates a colliding command without rejecting a chat and defers replacement until parent idle', async () => {
    const old = { skills: { 'old/SKILL.md': 'OLD_SKILL' }, settings: hookSettings('old-hook') }
    await upload('tok-a', 'user', old)
    const own = await chat('/work/atomic')
    try {
      await upload('tok-a', 'user', {
        skills: { 'new/SKILL.md': 'NEW_SKILL' },
        settings: hookSettings('new-hook'),
        commands: { 'team/check.md': 'one', 'team-check.md': 'two' },
      })
      await expect
        .poll(() => Object.keys(own.loaded().skills).sort(), { timeout: 60_000 })
        .toEqual(['new', 'team-check'])
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('new-hook')
      expect(JSON.stringify(own.client.frames)).toContain('Command and skill share the Antigravity name')
      const fresh = await Client.open(port)
      fresh.send({
        type: 'session:create',
        token: 'tok-a',
        protocolVersion: 1,
        codexHookProtocol: 1,
        cwd: '/work/atomic',
        engine: 'antigravity',
      })
      expect(await fresh.next((f) => f.type === 'session:error' || f.type === 'session:created')).toMatchObject({
        type: 'session:created',
      })
      fresh.close()
      const turn = own.send('wait for Stop')
      await expect
        .poll(() => fs.existsSync(path.join(own.session.settingsDir, 'fake-stop.pending')), { timeout: 60_000 })
        .toBe(true)
      await upload('tok-a', 'user', {
        skills: { 'latest/SKILL.md': 'LATEST_SKILL' },
        settings: hookSettings('latest-hook'),
      })
      expect(fs.readFileSync(path.join(own.session.settingsDir, '.agents/skills/new/SKILL.md'), 'utf8')).toContain(
        'NEW_SKILL',
      )
      expect(fs.existsSync(path.join(own.session.settingsDir, '.agents/skills/latest/SKILL.md'))).toBe(false)
      fs.writeFileSync(path.join(own.session.settingsDir, 'fake-stop.release'), '')
      await turn
      await expect.poll(() => Object.keys(own.loaded().skills), { timeout: 60_000 }).toEqual(['latest'])
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('latest-hook')
    } finally {
      own.close()
    }
  }, 240_000)

  it('reconnects after a real socket loss without spending an undispatched once hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('socket-once', { once: true }) })
    const own = await chat('/work/socket-retry')
    let resumed: Client | undefined
    try {
      own.client.hookResponse = () => new Promise(() => {})
      own.client.send({ type: 'session:submitText', data: 'tool read', submissionId: 'before-disconnect' })
      await own.client.next((f) => f.type === 'hook:execute')
      const conversationId = own.client.frames.find((f) => f.type === 'session:conversation-id')!.conversationId
      own.client.close()
      await expect.poll(() => own.session.detachedAt, { timeout: 60_000 }).toBeTruthy()
      // The native fake turn finishes after the dispatcher observes WS close.
      await expect
        .poll(() => fs.readFileSync(transcriptFile(conversationId), 'utf8'), {
          timeout: 60_000,
        })
        .toContain('Native tool denied by Bridge hook')
      resumed = await Client.open(port)
      resumed.send({ type: 'session:resume', token: 'tok-a', conversationId, codexHookProtocol: 1, protocolVersion: 1 })
      const created = await resumed.next((f) => f.type === 'session:created')
      expect(created).toMatchObject({ reattached: true, engine: 'antigravity' })
      await resumed.output('turn-end tool read')
      const { sessionCliControl } = await import('./session-cli-control')
      await expect.poll(() => sessionCliControl(own.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
      resumed.send({ type: 'session:submitText', data: 'tool read', submissionId: 'after-disconnect' })
      await resumed.next((f) => f.type === 'hook:execute')
      const call = await resumed.next((f) => f.type === 'mcp:call')
      await resumed.next((f) => f.type === 'session:activity' && !f.isWorking, 20_000, resumed.frames.indexOf(call) + 1)
      expect(resumed.hookCalls).toHaveLength(1)
    } finally {
      if (resumed) {
        resumed.send({ type: 'session:end' })
        resumed.close()
      } else own.close()
    }
  }, 240_000)

  it('keeps child Stop and status from closing a parent or applying its pending configuration', async () => {
    await upload('tok-a', 'user', { skills: { 'old/SKILL.md': 'OLD' } })
    const own = await chat('/work/child')
    try {
      const from = own.client.frames.length
      const turn = own.send('child turn')
      await expect
        .poll(() => fs.existsSync(path.join(own.session.settingsDir, 'fake-child.pending')), { timeout: 60_000 })
        .toBe(true)
      expect(own.client.frames.slice(from).filter((f) => f.type === 'session:activity' && !f.isWorking)).toHaveLength(0)
      await upload('tok-a', 'user', { skills: { 'new/SKILL.md': 'NEW' } })
      expect(own.loaded().reloads).toBe(0)
      fs.writeFileSync(path.join(own.session.settingsDir, 'fake-child.release'), '')
      await turn
      await expect.poll(() => own.loaded().reloads, { timeout: 60_000 }).toBeGreaterThan(0)
      // Parent Status(idle) and Stop(fullyIdle) may each publish the same snapshot.
      const working = own.client.frames
        .slice(from)
        .filter((f) => f.type === 'session:activity')
        .map((f) => f.isWorking)
      expect(working.filter((value, index) => index === 0 || value !== working[index - 1])).toEqual([true, false])
    } finally {
      own.close()
    }
  }, 240_000)

  it('withholds a blocked post-tool result and rechecks a hook-modified agent target', async () => {
    await upload('tok-a', 'user', {
      agents: { 'safe.md': '---\nname: safe\ndescription: safe\n---\nSAFE_AGENT' },
      settings: JSON.stringify({
        hooks: {
          PostToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'post-deny' }] }],
          PreToolUse: [{ matcher: 'invoke_subagent', hooks: [{ type: 'command', command: 'retarget' }] }],
        },
      }),
    })
    const own = await chat('/work/result')
    own.client.hookResponse = (f) =>
      success(
        f.command === 'post-deny'
          ? { decision: 'block', reason: 'SECRET_WITHHELD' }
          : {
              hookSpecificOutput: {
                updatedInput: { Subagents: [{ TypeName: 'unconfigured', Role: 'Other', Prompt: 'Other' }] },
              },
            },
      )
    try {
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(1)
      await expect
        .poll(() => JSON.stringify(own.client.frames).includes('result withheld by hook: SECRET_WITHHELD'), {
          timeout: 60_000,
        })
        .toBe(true)
      await own.send('agent safe')
      await expect
        .poll(() => JSON.stringify(own.client.frames).includes('Configured agent denied'), { timeout: 60_000 })
        .toBe(true)
      expect(JSON.stringify(own.client.frames)).not.toContain('Invoked agent: SAFE_AGENT')
    } finally {
      own.close()
    }
  }, 240_000)
})
