import { port, storedRequests, hookSettings, success, upload, chat } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import { createHash } from 'node:crypto'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import WebSocket from 'ws'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it.each([
    [false, '/cler\x1b[Da\x1b[I\r'],
    [true, '/cler\x1b[Da\x1b[O\r'],
    [false, '/cler\x1bODa\r'],
    [true, '/cler\x1bODa\x1b[I\r'],
  ] as const)(
    'rev60: follows terminal editing and focus sequences (deferred identity: %s, input: %j)',
    async (deferred, data) => {
      await upload('tok-a', 'user', {})
      const own = await chat('/work/rev58-clear')
      try {
        await own.send('before clear')
        const previous = own.session.cliConversationId
        if (deferred) fs.writeFileSync(path.join(own.session.settingsDir, 'fake-defer-clear-id'), '')
        const from = own.client.frames.length
        own.client.send({ type: 'session:input', data })
        if (!deferred) await expect.poll(() => own.session.cliConversationId, { timeout: 60_000 }).not.toBe(previous)
        await own.send('after clear')
        const declared = await own.client.next(
          (f) => f.type === 'session:conversation-id' && f.conversationId !== previous,
          20_000,
          from,
        )
        expect(declared.conversationId).toBe(own.session.cliConversationId)
        expect(declared.revision).toBeGreaterThan(1)
        own.client.send({
          type: 'session:conversation-id-ack',
          sessionId: own.session.id,
          conversationId: declared.conversationId,
          revision: declared.revision,
        })
        expect(await storedRequests(own.session.id)).toEqual(['after clear'])
      } finally {
        own.close()
      }
    },
    90_000,
  )

  it('rev60: retries an identity dropped by transport backpressure on the same connection', async () => {
    await upload('tok-a', 'user', {})
    const own = await chat('/work/rev60-backpressure')
    let buffered = 32 * 1024 * 1024
    const socket = own.session.ws!
    Object.defineProperty(socket, 'bufferedAmount', { configurable: true, get: () => buffered })
    try {
      const previous = own.session.cliConversationId
      const from = own.client.frames.length
      own.client.send({ type: 'session:input', data: '/clear\r' })
      await expect.poll(() => own.session.cliConversationId, { timeout: 60_000 }).not.toBe(previous)
      buffered = 0
      const declared = await own.client.next(
        (f) => f.type === 'session:conversation-id' && f.conversationId !== previous,
        10_000,
        from,
      )
      own.client.send({
        type: 'session:conversation-id-ack',
        sessionId: own.session.id,
        conversationId: declared.conversationId,
        revision: declared.revision,
      })
      await own.send('after backpressure')
      expect(await storedRequests(own.session.id)).toEqual(['after backpressure'])
      expect(own.client.ws.readyState).toBe(WebSocket.OPEN)
    } finally {
      delete (socket as unknown as { bufferedAmount?: number }).bufferedAmount
      own.close()
    }
  }, 240_000)

  it('rev58: refuses a rewrite that would bypass another conditional hook', async () => {
    await upload('tok-a', 'user', {
      settings: JSON.stringify({
        hooks: {
          PreToolUse: [
            { matcher: 'Read', hooks: [{ type: 'command', command: 'rewrite-target' }] },
            { matcher: 'Read', hooks: [{ type: 'command', command: 'deny-target', if: 'Read(**/denied.txt)' }] },
          ],
        },
      }),
    })
    const own = await chat('/work/rev58-retarget')
    own.client.hookResponse = (f) =>
      success({
        hookSpecificOutput:
          f.command === 'rewrite-target'
            ? { updatedInput: { file_path: 'denied.txt' } }
            : { permissionDecision: 'deny' },
      })
    try {
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 240_000)

  it('keeps chat available but blocks a tool with an unsupported protective condition', async () => {
    const hash = createHash('sha256').update('tok-a').digest('hex').slice(0, 16)
    const response = await fetch(`http://127.0.0.1:${port}/api/sync/${hash}/user`, {
      method: 'POST',
      headers: { authorization: 'Bearer tok-a', 'content-type': 'application/json' },
      body: JSON.stringify({ settings: hookSettings('unsafe-condition', { if: 'invoke_subagent(secret)' }) }),
    })
    const body = await response.json()
    expect(body.configurationErrors).toBeUndefined()
    const own = await chat('/work/unsupported-condition')
    try {
      await own.client.next(
        (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('condition requires'),
      )
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(0)
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 240_000)

  it('loads user and project rules into the CLI discovery tree without leaking to another owner', async () => {
    await upload('tok-a', 'user', {
      rules: { 'user.md': 'USER_RULE_SENTINEL' },
      claudeMd: 'USER_INSTRUCTIONS_SENTINEL',
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/rules',
      rules: { 'project.md': 'PROJECT_RULE_SENTINEL' },
      claudeMd: 'PROJECT_INSTRUCTIONS_SENTINEL',
    })
    const own = await chat('/work/rules')
    const other = await chat('/work/rules', 'tok-b')
    try {
      expect(JSON.stringify(own.loaded().rules)).toContain('USER_RULE_SENTINEL')
      expect(JSON.stringify(own.loaded().rules)).toContain('PROJECT_RULE_SENTINEL')
      expect(own.loaded().instructions).toContain('USER_INSTRUCTIONS_SENTINEL')
      expect(own.loaded().instructions).toContain('PROJECT_INSTRUCTIONS_SENTINEL')
      expect(JSON.stringify(other.loaded())).not.toContain('SENTINEL')
    } finally {
      own.close()
      other.close()
    }
  }, 240_000)

  it('discovers skills, agents and nested slash commands and reloads an exact skill snapshot', async () => {
    await upload('tok-a', 'user', {
      skills: { 'review/SKILL.md': 'USER_REVIEW' },
      commands: { 'team/check.md': 'COMMAND_SENTINEL $ARGUMENTS' },
      agents: { 'reviewer.md': '---\nname: reviewer\ndescription: Review\ntools: Read\n---\nAGENT_SENTINEL' },
    })
    await upload('tok-a', 'project', { projectPath: '/work/skills', skills: { 'review/SKILL.md': 'PROJECT_REVIEW' } })
    const own = await chat('/work/skills')
    try {
      expect(own.loaded().skills.review.body).toContain('PROJECT_REVIEW')
      expect(own.loaded().agents.reviewer.meta).toMatchObject({
        subagent: true,
        mainAgent: false,
        tools: [],
        inheritMcp: false,
        mcpServers: [expect.objectContaining({ name: 'bridge', enabledTools: ['Read'] })],
      })
      await own.send('agent reviewer')
      await expect
        .poll(() => own.client.frames.some((f) => JSON.stringify(f).includes('Invoked agent: AGENT_SENTINEL')))
        .toBe(true)
      // The launch shows as the shared subagent card, settled by its result.
      const card = () =>
        own.client.frames
          .filter((f) => f.type === 'jsonl:entries')
          .flatMap((f) => f.entries ?? [])
          .flatMap((e: { message?: { content?: unknown } }) =>
            Array.isArray(e.message?.content) ? (e.message.content as Array<Record<string, unknown>>) : [],
          )
      await expect
        .poll(() => card().find((b) => b.type === 'tool_use' && b.name === 'Agent')?.input)
        .toEqual({ description: 'Code Reviewer', subagent_type: 'reviewer', prompt: 'Review the change' })
      const use = card().find((b) => b.type === 'tool_use' && b.name === 'Agent')!
      expect(card().find((b) => b.type === 'tool_result' && b.tool_use_id === use.id)?.content).toBe(
        'Subagent report: AGENT_SENTINEL',
      )
      await own.send('/team-check changes')
      await expect
        .poll(
          () =>
            own.client.frames.some(
              (f) => JSON.stringify(f).includes('Invoked skill:') && JSON.stringify(f).includes('COMMAND_SENTINEL'),
            ),
          { timeout: 60_000 },
        )
        .toBe(true)
      await upload('tok-a', 'project', { projectPath: '/work/skills', skills: { 'next/SKILL.md': 'NEXT_SKILL' } })
      await expect.poll(() => own.loaded().reloads, { timeout: 60_000 }).toBeGreaterThan(0)
      expect(own.loaded().skills.review.body).toContain('USER_REVIEW')
      expect(own.loaded().skills.next.body).toContain('NEXT_SKILL')
      await upload('tok-a', 'user', { skills: {} })
      await expect.poll(() => Object.keys(own.loaded().skills), { timeout: 60_000 }).toEqual(['next'])
    } finally {
      own.close()
    }
  }, 240_000)
})
