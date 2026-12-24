import { state, claudeMonitor } from './session-codex-fixture.test-support'
import { text, type Client } from '../../../test-support/session-client'
import { beforeEach, afterEach, vi } from 'vitest'

// One chat, one conversation across engines (conversation/manifest.ts): the
// tab keeps its conversation id, the joining engine starts with the history.
beforeEach(() => {
  vi.stubEnv('NODE_ENV', 'test')
  vi.stubEnv('BRIDGE_DEV_FAKE_CLI', '1')
  vi.stubEnv('BRIDGE_FAKE_CLI_HOME', state.home)
  claudeMonitor.record({ loggedIn: true })
})
afterEach(() => {
  vi.unstubAllEnvs()
  claudeMonitor.record({ loggedIn: false })
})

async function switchTo(client: Client, engine: string, model: string, extra: Record<string, unknown> = {}) {
  const from = client.frames.length
  const t0 = performance.now()
  client.send({ type: 'session:switch-engine', engine, model, ...extra })
  const restarted = await client.next(
    (f) => f.type === 'session:restarted' || f.type === 'session:engine-switch-failed',
    15_000,
    from,
  )
  return { restarted, from, ms: performance.now() - t0 }
}
const after = (client: Client, from: number) => (pred: (e: Record<string, any>) => boolean) =>
  client.entry(
    (e) => pred(e) && client.frames.findIndex((f) => f.type === 'jsonl:entries' && f.entries.includes(e)) >= from,
    15_000,
  )
/** A new answer: the replay after a switch repeats earlier ones after `from`. */
const answerAfter = (client: Client, from: number, prefix: string) => {
  const old = new Set(
    client.frames
      .slice(0, from)
      .filter((f) => f.type === 'jsonl:entries')
      .flatMap((f) => f.entries.map((e: Record<string, any>) => e.uuid)),
  )
  return after(client, from)((e) => e.type === 'assistant' && text(e).startsWith(prefix) && !old.has(e.uuid))
}

export { switchTo, after, answerAfter }
