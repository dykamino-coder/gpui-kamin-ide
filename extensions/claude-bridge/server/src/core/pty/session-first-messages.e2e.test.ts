// INC-2026-0046: the second message, sent right after the first one of a new
// chat, once did not reach the CLI. Both go out here before the engine has
// started, then one more pair once it is idle, on every engine.
import { expect, it, vi } from 'vitest'
import { chat, ENGINES, type Engine, type HostClient } from './session-three-engines.test-support'
import { text } from '../../../test-support/session-client'

const MESSAGE: Record<Engine, (word: string) => [typed: string, answer: string]> = {
  claude: (word) => [`/fake-note ${word}`, `noted: ${word}`],
  codex: (word) => [`remember ${word}`, `echo: remember ${word}`],
  antigravity: (word) => [`remember ${word}`, `Fake response: remember ${word}`],
}
const chatRows = (client: HostClient) => [
  ...new Map(
    client
      .entries()
      .filter((e) => e.type === 'user' || e.type === 'assistant')
      .map((e) => [e.uuid, e]),
  ).values(),
]

it.each(ENGINES)(
  '%s: two messages sent in one go are both read, once each and in order',
  async (engine) => {
    // The scripted Claude writes what was typed into its transcript, as the real one does.
    vi.stubEnv('BRIDGE_FAKE_CLI_RECORD_INPUT', '1')
    const client = await chat(engine)
    const words = ['harbour', 'lighthouse', 'pier', 'beacon']
    const send = (word: string) =>
      client.send({ type: 'session:submitText', data: MESSAGE[engine](word)[0], submissionId: word })
    const answered = (word: string) =>
      client.entry((e) => e.type === 'assistant' && text(e).startsWith(MESSAGE[engine](word)[1]), 30_000)

    for (const pair of [words.slice(0, 2), words.slice(2)]) {
      for (const word of pair) send(word)
      for (const word of pair) await answered(word)
    }

    const receipts = (word: string) => client.frames.filter((f) => f.type === 'session:submission' && f.id === word)
    for (const word of words) {
      await expect.poll(() => receipts(word).at(-1)?.state, { timeout: 10_000 }).toMatch(/^(read|fallback)$/)
      expect(receipts(word).some((f) => f.rejected)).toBe(false)
    }
    const typed = chatRows(client)
      .filter((e) => e.type === 'user')
      .map(text)
      .flatMap((said) => words.filter((word) => said.includes(word)))
    expect(typed).toEqual(words)
    client.send({ type: 'session:end' })
    client.close()
  },
  90_000,
)
