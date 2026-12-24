import { state, port, createChat, say } from './session-codex-fixture.test-support'
import { switchTo, after, answerAfter } from './session-switch-fixture.test-support'
import { Client, text } from '../../../test-support/session-client'
import { describe, expect, it } from 'vitest'

const MODEL = { codex: 'gpt-fake', claude: 'claude-sonnet-5-5' }

/** Every record uuid the client got in `jsonl:entries` frames between two frame indexes. */
const uuids = (client: Client, from: number, to = client.frames.length) =>
  client.frames
    .slice(from, to)
    .filter((f) => f.type === 'jsonl:entries')
    .flatMap((f) => f.entries.map((e: Record<string, any>) => e.uuid as string))

describe('engine switch inside a known conversation', () => {
  it('goes on from the records the client shows: no reload, no record sent twice', async () => {
    const client = await Client.open(port)
    try {
      const created = await createChat(client, { engine: 'claude', cwd: state.home, history: { mode: 'paged' } })
      expect(created).toMatchObject({ engine: 'claude' })
      await say(client, '/fake-note 6113', 'k1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 6113', 15_000)

      // The first switch makes the chat's unified log: the client loads it once.
      const toGpt = await switchTo(client, 'codex', MODEL.codex, { keepHistory: true })
      expect(toGpt.restarted.historyKept).toBeUndefined()
      await after(client, toGpt.from)((e) => e.type === 'assistant' && text(e) === 'noted: 6113')
      let mark = client.frames.length
      await say(client, 'second on gpt', 'k2')
      await answerAfter(client, mark, 'echo: second on gpt')

      // Inside the same unified log: the joining watcher goes on where the leaving one stopped.
      for (const [engine, model] of [
        ['claude', MODEL.claude],
        ['codex', MODEL.codex],
      ] as const) {
        const shown = new Set(uuids(client, 0))
        const sw = await switchTo(client, engine, model, { keepHistory: true })
        expect(sw.restarted).toMatchObject({ engine, historyKept: true })
        await after(client, sw.from)((e) => e.subtype === 'engine_switch' && e.model === model)
        mark = client.frames.length
        await say(client, `/fake-recall 6113`, `k-${engine}`)
        expect(text(await answerAfter(client, mark, 'recall:'))).toContain('noted: 6113')
        const statuses = client.frames.slice(sw.from).filter((f) => f.type === 'jsonl:status')
        expect(statuses.some((f) => f.compacted)).toBe(false)
        expect(uuids(client, sw.from).filter((u) => shown.has(u))).toEqual([])
      }
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)

  it('replays the log as before for a client that does not keep its chat', async () => {
    const client = await Client.open(port)
    try {
      await createChat(client, { engine: 'claude', cwd: state.home, history: { mode: 'paged' } })
      await say(client, '/fake-note 6114', 'o1')
      await client.entry((e) => e.type === 'assistant' && text(e) === 'noted: 6114', 15_000)
      await switchTo(client, 'codex', MODEL.codex)
      const back = await switchTo(client, 'claude', MODEL.claude)
      expect(back.restarted.historyKept).toBeUndefined()
      expect(client.frames.slice(back.from).some((f) => f.type === 'jsonl:status' && f.compacted)).toBe(true)
      await after(client, back.from)((e) => e.type === 'assistant' && text(e) === 'noted: 6114')
    } finally {
      client.send({ type: 'session:end' })
      client.close()
    }
  }, 60_000)
})
