import { hookSettings, plugin, success, upload, chat } from './session-antigravity-fixture.test-support'
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

describe('Antigravity chat over the Bridge session WebSocket', () => {
  it('applies the client expansion decision before sending a command to Antigravity', async () => {
    await upload('tok-a', 'user', {
      commands: { 'audit.md': 'REVIEW $ARGUMENTS' },
      settings: JSON.stringify({
        hooks: { UserPromptExpansion: [{ matcher: 'audit', hooks: [{ type: 'command', command: 'check' }] }] },
      }),
    })
    const own = await chat('/work/audit')
    try {
      own.client.hookResponse = () => success({ decision: 'block', reason: 'restricted' })
      own.client.send({ type: 'session:submitText', data: '/audit private', submissionId: 'audit-1' })
      const blocked = await own.client.next((f) => f.type === 'session:submission' && f.id === 'audit-1')
      expect(blocked).toMatchObject({
        rejected: true,
        state: 'cancelled',
        warning: expect.stringContaining('restricted'),
      })
      expect(own.client.hookCalls).toContainEqual(
        expect.objectContaining({
          event: 'UserPromptExpansion',
          payload: expect.objectContaining({ command_name: 'audit', command_args: 'private' }),
        }),
      )
      await own.send('next message')
    } finally {
      own.close()
      await upload('tok-a', 'user', { settings: '{}', commands: {} })
    }
  }, 45_000)

  it('relays owned settings hooks repeatedly with conditions and decisions, isolated from another session', async () => {
    await upload('tok-a', 'user', {
      settings: JSON.stringify({
        hooks: {
          PreToolUse: [
            {
              matcher: 'Read',
              hooks: [{ type: 'command', command: 'user-deny', once: true, if: 'Read(**/denied.txt)' }],
            },
          ],
        },
      }),
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/hooks',
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'project-update' }] }],
        }),
      },
    })
    const own = await chat('/work/hooks')
    const other = await chat('/work/hooks', 'tok-b')
    try {
      await own.send('tool read deny')
      expect(own.client.mcpCalls).toHaveLength(0)
      expect(own.client.hookCalls.filter((f) => f.command === 'user-deny')).toHaveLength(1)
      await own.send('tool read deny')
      expect(own.client.hookCalls.filter((f) => f.command === 'user-deny')).toHaveLength(2)
      expect(own.client.hookCalls.filter((f) => f.command === 'project-update')).toHaveLength(2)
      expect(own.client.mcpCalls).toHaveLength(0)
      await other.send('tool read deny')
      expect(other.client.hookCalls).toHaveLength(0)
      expect(other.client.mcpCalls).toHaveLength(1)
    } finally {
      own.close()
      other.close()
    }
  }, 240_000)

  it('keeps chat available but blocks tools protected by unreviewed project and shared-server hooks', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('safe-user') })
    const own = await chat('/work/trust')
    try {
      await upload('tok-a', 'project', { projectPath: '/work/trust', settings: hookSettings('unsafe') })
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('project commands'))
      await upload('tok-a', 'project', {
        projectPath: '/work/trust',
        plugins: {
          'checks@local': plugin({
            PreToolUse: [{ hooks: [{ type: 'command', command: 'unsafe', host: 'server' }] }],
          }),
        },
      })
      await own.client.next(
        (f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('authenticated client'),
      )
      await upload('tok-a', 'user', {
        settings: JSON.stringify({
          hooks: {
            PreToolUse: [
              {
                hooks: [{ type: 'http', url: 'https://example.invalid', headers: { Authorization: '$SERVER_SECRET' } }],
              },
            ],
          },
        }),
      })
      await own.client.next((f) => f.type === 'jsonl:entries' && JSON.stringify(f.entries).includes('http handlers'))
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(0)
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 240_000)

  it('selects the effective plugin snapshot per project including an explicitly empty list and ignores plugin rules', async () => {
    await upload('tok-a', 'user', {
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'plugin-hook' }] }],
        }),
      },
    })
    await upload('tok-a', 'project', {
      projectPath: '/work/plugin-enabled',
      plugins: {
        'checks@local': plugin({
          PreToolUse: [{ matcher: 'Read', hooks: [{ type: 'command', command: 'plugin-hook' }] }],
        }),
      },
    })
    await upload('tok-a', 'project', { projectPath: '/work/plugin-disabled', plugins: {} })
    const a = await chat('/work/plugin-enabled')
    const b = await chat('/work/plugin-disabled')
    try {
      expect(JSON.stringify(a.loaded())).not.toContain('PLUGIN_RULE')
      expect(JSON.stringify(a.loaded())).toContain('PLUGIN_SKILL')
      expect(a.loaded().skills['checks:check'].body).toContain('PLUGIN_COMMAND')
      expect(JSON.stringify(b.loaded())).not.toContain('PLUGIN_')
      await a.send('tool read')
      await b.send('tool read')
      expect(a.client.hookCalls.map((f) => f.command)).toEqual(['plugin-hook'])
      expect(b.client.hookCalls).toHaveLength(0)
    } finally {
      a.close()
      b.close()
    }
  }, 240_000)

  it('activates path rules for Bridge MCP files only in the matching conversation and project root', async () => {
    await upload('tok-a', 'user', {
      rules: { 'conditional.md': '---\npaths: allowed.txt\n---\nCONDITIONAL_RULE_SENTINEL' },
    })
    const own = await chat('/work/conditional')
    try {
      const { nativeTranscriptPath } = await import('../conversation/native-paths')
      const transcript = nativeTranscriptPath({
        settingsDir: own.session.settingsDir,
        nativeId: own.client.frames.find((frame) => frame.type === 'session:conversation-id')!.conversationId,
      })!
      await own.send('tool read')
      await expect.poll(() => fs.readFileSync(transcript, 'utf8')).toContain('CONDITIONAL_RULE_SENTINEL')
      const from = fs.readFileSync(transcript, 'utf8').length
      await own.send('tool deny')
      expect(fs.readFileSync(transcript, 'utf8').slice(from)).not.toContain('CONDITIONAL_RULE_SENTINEL')
    } finally {
      own.close()
    }
  }, 240_000)

  it('rejects an obsolete permission tied to a waiting concrete tool call', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('slow-allow') })
    const own = await chat('/work/policy')
    let release!: (value: Record<string, unknown>) => void
    own.client.hookResponse = () =>
      new Promise((resolve) => {
        release = resolve
      })
    try {
      const turn = own.send('tool read')
      await expect.poll(() => own.client.hookCalls.length, { timeout: 60_000 }).toBe(1)
      expect(own.client.hookCalls[0]?.payload.tool_use_id).toBeTruthy()
      await upload('tok-a', 'user', { settings: hookSettings('user-deny') })
      own.client.hookResponse = undefined
      release(success({ hookSpecificOutput: { permissionDecision: 'allow' } }))
      await turn
      expect(own.client.mcpCalls).toHaveLength(0)
      await expect.poll(() => own.loaded().reloads, { timeout: 60_000 }).toBeGreaterThan(0)
      await own.send('tool read')
      expect(own.client.hookCalls.at(-1)?.command).toBe('user-deny')
      expect(own.client.mcpCalls).toHaveLength(0)
    } finally {
      own.close()
    }
  }, 240_000)

  it('retries a once hook after a disconnected dispatch instead of consuming an unexecuted hook', async () => {
    await upload('tok-a', 'user', { settings: hookSettings('retry-once', { once: true }) })
    const own = await chat('/work/retry')
    try {
      own.client.hookResponse = () => ({
        exitCode: 1,
        outcome: 'error',
        stderr: 'Client disconnected',
        stdout: '',
        durationMs: 0,
      })
      await own.send('tool read')
      expect(own.client.mcpCalls).toHaveLength(0)
      own.client.hookResponse = () => success()
      await own.send('tool read')
      expect(own.client.hookCalls).toHaveLength(2)
      expect(own.client.mcpCalls).toHaveLength(1)
    } finally {
      own.close()
    }
  }, 240_000)
})
