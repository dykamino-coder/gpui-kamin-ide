import { h, rows, chat } from './antigravity-test-env.test-support'
import { start } from './antigravity-test-driver.test-support'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('Antigravity interactive driver through a real PTY and fake CLI', { timeout: 120_000 }, () => {
  it('writes the cumulative cost agy reports and derives each increase once', async () => {
    vi.stubEnv('FAKE_AGY_COST', '1')
    const cli = await start()
    for (const text of ['first text', 'second text']) {
      cli.session.pty.write(`${text}\r`)
      await expect
        .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
          timeout: 60_000,
        })
        .toBe(`Fake response: ${text}`)
    }
    const costs = () => rows(cli.projection()).filter((row) => row.subtype === 'engine_cost')
    // Keep the native running total; readers derive increments per conversation.
    await expect.poll(() => costs().map((row) => row.costUsd), { timeout: 60_000 }).toEqual([0.0125, 0.025])
    expect(costs().every((row) => row.costMode === 'cumulative')).toBe(true)
    const { accumulateJsonlStats, resetJsonlStats } = await import('./session-jsonl-stats')
    resetJsonlStats(cli.session)
    for (const row of rows(cli.projection())) accumulateJsonlStats(cli.session, row)
    expect(cli.session.engineCosts).toEqual({ antigravity: { usd: 0.025, estimated: true } })
    expect(costs().every((row) => row.engine === 'antigravity' && row.estimated === true)).toBe(true)
    // Bookkeeping: no conversation line hangs on it.
    const parents = new Set(rows(cli.projection()).map((row) => row.parentUuid))
    expect(costs().some((row) => parents.has(row.uuid))).toBe(false)
    expect(rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))).toContainEqual(
      expect.objectContaining({
        reason: 'status line cost',
        cost: 'total_usd:positive,subagent_usd:zero,estimated:boolean',
      }),
    )
  }, 60000)

  it("writes agy's own count of its context after the turn's usage, for the chat's meter", async () => {
    // Live agy 1.5.20: its status line counted 30681 (its /context) where the
    // model's usage said 22477, and the meter showed 22.5K.
    vi.stubEnv('FAKE_AGY_CONTEXT', '1')
    const cli = await start()
    for (const text of ['first text', 'second text']) {
      cli.session.pty.write(`${text}\r`)
      await expect
        .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message.content?.[0]?.text, {
          timeout: 60_000,
        })
        .toBe(`Fake response: ${text}`)
    }
    const counted = () => rows(cli.projection()).filter((row) => row.subtype === 'engine_context')
    await expect.poll(() => counted().map((row) => row.contextTokens), { timeout: 60_000 }).toEqual([30100, 30200])
    expect(counted().every((row) => row.engine === 'antigravity')).toBe(true)
    const all = rows(cli.projection())
    // Each count follows its turn's usage line, and nothing hangs on it.
    const usage = all.map((row, i) => (row.subtype === 'api_usage' ? i : -1)).filter((i) => i >= 0)
    const context = all.map((row, i) => (row.subtype === 'engine_context' ? i : -1)).filter((i) => i >= 0)
    expect(context[0]).toBeGreaterThan(usage[0]!)
    expect(context[1]).toBeGreaterThan(usage[1]!)
    const parents = new Set(all.map((row) => row.parentUuid))
    expect(counted().some((row) => parents.has(row.uuid))).toBe(false)
    const { engineContextOf } = await import('@kamin/bridge-contracts/engine-accounting')
    expect(counted().map((row) => engineContextOf(row))).toEqual([30100, 30200])
    const { accumulateJsonlStats, resetJsonlStats } = await import('./session-jsonl-stats')
    resetJsonlStats(cli.session)
    for (const row of all) accumulateJsonlStats(cli.session, row)
    expect(cli.session.contextTokens).toBe(30200)
  }, 60000)

  it("follows the new conversation agy's /clear starts instead of refusing its hooks", async () => {
    const cli = await start()
    const followed: string[] = []
    cli.session.jsonlWatcher = {
      stop() {},
      getFilePath: () => null,
      followFixedTranscript(file: string) {
        followed.push(file)
        h.watches.push(file)
        return true
      },
    }
    const answer = () => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text
    cli.session.pty.write('first text\r')
    await expect.poll(answer, { timeout: 60_000 }).toBe('Fake response: first text')
    const first = cli.session.cliConversationId
    // The chat queued /clear and delivered it to the terminal (session-io.ts).
    const { trackTerminalCommand } = await import('./terminal-command-receipts')
    trackTerminalCommand(cli.session, 'queued-clear', '/clear', Date.now())
    cli.session.pty.write('/clear\r')
    await expect.poll(() => cli.session.cliConversationId, { timeout: 60_000 }).not.toBe(first)
    // Its receipt: the queue item is done once agy runs the new conversation.
    expect(cli.messages).toContainEqual(
      expect.objectContaining({ type: 'session:submission', id: 'queued-clear', committed: true }),
    )
    expect(followed).toHaveLength(1)
    expect(path.basename(followed[0]!, '.jsonl')).toBe(cli.session.cliConversationId)
    // The new conversation runs in the chat: its turn lands in its own projection.
    cli.session.pty.write('second text\r')
    await expect.poll(answer, { timeout: 60_000 }).toBe('Fake response: second text')
    expect(JSON.stringify(rows(cli.projection()))).not.toContain('first text')
    expect(cli.session.state).toBe('running')
    expect(cli.messages.filter((m) => m.type === 'session:error')).toEqual([])
    const diagnostic = rows(path.join(cli.session.settingsDir, 'antigravity-diagnostic.jsonl'))
    expect(diagnostic.filter((row) => row.reason === 'invalid hook or status payload')).toEqual([])
    expect(diagnostic).toContainEqual(expect.objectContaining({ reason: 'native conversation changed' }))
  }, 60000)

  it('keeps a turn ended by a quota error ended when a late status line still says working', async () => {
    const cli = await start()
    const { sessionCliControl } = await import('./session-cli-control')
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    await expect.poll(() => sessionCliControl(cli.session)?.liveWork(), { timeout: 60_000 }).toBeNull()
    const conversationId = cli.session.cliConversationId
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
    await cli.session.nativeHooks?.('Stop', {
      conversationId,
      terminationReason: 'ERROR',
      error: 'HTTP 429 RESOURCE_EXHAUSTED',
    })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
    // agy's status line is written after the hook: its last frame of the failed turn.
    await cli.session.nativeHooks?.('Status', { conversationId, agent_state: 'working' })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
    // Inside the next turn the status line is authoritative again.
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    await cli.session.nativeHooks?.('Status', { conversationId, agent_state: 'tool_use' })
    expect(sessionCliControl(cli.session)?.liveWork()).toBe('turn')
    await cli.session.nativeHooks?.('Stop', { conversationId, fullyIdle: true })
    expect(sessionCliControl(cli.session)?.liveWork()).toBeNull()
  }, 60000)

  it('notes a quota error in the chat with its sentence once', async () => {
    const cli = await start()
    cli.session.pty.write('first text\r')
    await expect
      .poll(() => fs.existsSync(cli.projection()) && chat(cli.projection()).at(-1)?.message?.content?.[0]?.text, {
        timeout: 60_000,
      })
      .toBe('Fake response: first text')
    const conversationId = cli.session.cliConversationId
    const quota =
      'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 58h29m20s.'
    await cli.session.nativeHooks?.('PreInvocation', { conversationId })
    await cli.session.nativeHooks?.('Stop', {
      conversationId,
      terminationReason: 'ERROR',
      error: `generating and executing: transport error (ResourceExhausted, HTTP 429): ${quota}: RESOURCE_EXHAUSTED (code 429): ${quota}`,
    })
    await expect
      .poll(() => rows(cli.projection()).find((row) => row.type === 'system' && row.level === 'error')?.content, {
        timeout: 60_000,
      })
      .toBe(`generating and executing: transport error (ResourceExhausted, HTTP 429): ${quota}`)
  }, 60000)
})
