import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it, vi } from 'vitest'

describe('codex chat over the Bridge session WebSocket', () => {
  it.each([false, true])(
    'shows /status before the first Codex turn with rounded mtimes (sibling=%s)',
    async (sibling) => {
      const client = await Client.open(port)
      // Some filesystems round mtimes to before the WS admission. Preserve that
      // timestamp on the immediate local status record, without another turn.
      const realAppend = fs.appendFileSync
      const append = vi.spyOn(fs, 'appendFileSync').mockImplementation((file, data, options) => {
        realAppend(file, data, options)
        if (typeof file === 'string' && String(data).includes('ChatGPT status ·')) fs.utimesSync(file, 1, 1)
      })
      try {
        const created = await createChat(client, { engine: 'codex' })
        const { getSession } = await import('./session-core')
        const active = getSession(created.sessionId)!
        if (sibling) {
          const { computeProjectSlug } = await import('../conversation/native-paths')
          const directory = path.join(state.home, '.claude', 'projects', computeProjectSlug(active.settingsDir))
          fs.mkdirSync(directory, { recursive: true })
          // A newer sibling must never become this thread's initial transcript.
          const other = path.join(directory, '11111111-2222-4333-8444-555555555555.jsonl')
          fs.writeFileSync(
            other,
            JSON.stringify({ type: 'system', uuid: 'other-thread', content: 'different chat' }) + '\n',
          )
          fs.utimesSync(other, Date.now() / 1000 + 10, Date.now() / 1000 + 10)
        }

        const rpc = path.join(state.home, 'codex-home', 'fake-state', 'rpc.jsonl')
        const starts = () =>
          fs
            .readFileSync(rpc, 'utf8')
            .split('\n')
            .filter((line) => line.includes('"method":"turn/start"')).length
        const before = starts()
        expect(await say(client, '/status', 'status-command')).toMatchObject({ state: 'read' })
        await client.entry(
          (e) => e.type === 'system' && String(e.content).includes('model: gpt-fake · next-turn effort: medium'),
        )
        expect(starts()).toBe(before)
        // The chat answers the command in place and is free again: no turn waits.
        const receipt = client.frames.findLast((f) => f.type === 'session:submission' && f.id === 'status-command')
        expect(receipt).toMatchObject({ state: 'read', committed: true })
        expect(receipt!.localResponse).toContain('model: gpt-fake · next-turn effort: medium')
        const statusTranscript = active.jsonlWatcher!.getFilePath()
        expect(statusTranscript).toBeTruthy()
        await say(client, 'describe /status', 'ordinary-text')
        await client.entry((e) => text(e).startsWith('echo: describe /status'))
        const { compactionScanner } = await import('./compaction-scanner')
        await compactionScanner.sweep()
        expect(active.jsonlWatcher!.getFilePath()).toBe(statusTranscript)
        expect(client.entries().some((entry) => entry.uuid === 'other-thread')).toBe(false)
        expect(starts()).toBe(before + 1)
      } finally {
        append.mockRestore()
        client.send({ type: 'session:end' })
        client.close()
      }
    },
  )

  it('switches model and effort for the next turn, interrupts, and explains failures', async () => {
    const client = await Client.open(port)
    await createChat(client, { engine: 'codex' })
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    expect(await client.next((f) => f.type === 'session:model-changed')).toMatchObject({
      model: 'gpt-fake-mini',
      inPlace: true,
    })
    client.send({ type: 'session:change-effort', effort: 'max' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'max')
    await say(client, 'after switch', 's1')
    const switched = await client.entry((e) => text(e) === 'echo: after switch [model=gpt-fake-mini effort=max]')
    // The reply is labelled with the model that produced it, not the chat's first one.
    expect(switched.message.model).toBe('gpt-fake-mini')
    client.send({ type: 'session:change-effort', effort: 'ultra' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'ultra')
    await say(client, 'native level', 's-ultra')
    await client.entry((e) => text(e) === 'echo: native level [model=gpt-fake-mini effort=ultra]')

    // A restricted model picks its listed default when the old effort cannot carry over.
    client.send({ type: 'session:change-model', model: 'gpt-fake' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake' && f.effort === 'medium')
    const rejectedFrom = client.frames.length
    client.send({ type: 'session:change-effort', effort: 'xhigh' })
    await client.next((f) => f.type === 'session:model-changed' && f.effort === 'medium', 5_000, rejectedFrom)
    await say(client, 'restricted model', 's-restricted')
    await client.entry((e) => text(e) === 'echo: restricted model [model=gpt-fake effort=medium]')
    const restoredFrom = client.frames.length
    client.send({ type: 'session:change-model', model: 'gpt-fake-mini' })
    await client.next((f) => f.type === 'session:model-changed' && f.model === 'gpt-fake-mini', 5_000, restoredFrom)

    // A Claude id cannot move a codex chat to another engine.
    const before = client.frames.length
    client.send({ type: 'session:change-model', model: 'claude-opus-5-5' })
    expect(await client.next((f) => f.type === 'session:model-changed', 5_000, before)).toMatchObject({
      model: 'gpt-fake-mini',
    })

    await say(client, '/fake-slow', 's2')
    await client.next((f) => f.type === 'streaming:entry' && f.entry.message.content[0].text.length > 0)
    client.send({ type: 'session:interrupt' })
    await client.entry((e) => e.type === 'system' && e.interruptedByUser === true)

    await say(client, '/fake-fail stream error: unexpected status 407 Proxy Authentication Required', 's3')
    const failure = await client.entry((e) => e.type === 'system' && e.level === 'error')
    expect(failure.content).toContain('corporate proxy requires authentication')
    client.send({ type: 'session:end' })
    client.close()
  }, 30_000)
})
