// The mod keeps the CLI's composer free of texts Bridge delivered. The composer here
// does what Claude Code 2.1.354 did when it was driven in a terminal: a refused prompt
// comes back under the draft, a stopped one only into an empty composer, queued ones
// joined and before the composer can be read, a long paste as its placeholder and an image path as its tag. Each such write is
// a `prompt.change` of the origin `engine`; a placeholder keeps its number when its prompt
// comes back unread and gets a new one after a stopped turn.
import { expect, vi } from 'vitest'
import { createState } from '../../cli-mod/hooks/exchange.js'
import { registerTransport } from '../../cli-mod/hooks/transport.js'
import { CLI_MOD_VERSION } from './cli-mod-transport'

export const FILE = '/home/workspace/.bridge-uploads/0f3c/payload/hookfile.txt'
const PLACEHOLDER = /\[Pasted text #(\d+) \+\d+ lines\]/g
type Prompt = { text: string; shown: string }

export async function cli() {
  let now = 1000
  let composer = ''
  const pasted = new Map<number, string>()
  let pastes = 0
  let dialog = false
  let ids = 0
  let unsent: string | undefined
  let untyped: true | undefined
  let inTurn = false
  let queued: Prompt[] = []
  const commands: object[] = []
  const acks: number[] = []
  const refused: number[] = []
  const waiting: (string | undefined)[] = []
  const sent: string[] = []
  const turns: string[] = []
  const returned: string[] = []
  let tick = async () => {}
  const hooks = new Map<string, (engine: unknown, event: object, next: () => unknown) => unknown>()
  const reads = vi.fn(async () => ({ text: composer, cursor: composer.length }))
  const engine = {
    env: { get: async (key: string) => (key.endsWith('CONDITIONS') ? '' : 'bridge') },
    session: { version: async () => ({ version: CLI_MOD_VERSION }) },
    clock: { now: async () => now, every: (_: number, run: typeof tick) => (tick = run) },
    http: {
      fetch: async (url: string, { body }: { body: string }) => {
        const { acks: done = [], inputEvents = [], turns: seen = [] } = JSON.parse(body)
        for (const { turnId, submissionId } of seen) if (turnId) turns.push(`${turnId} ${submissionId}`)
        for (const { id, rejected, returned: back } of done) {
          if (rejected) refused.push(id)
          if (id) acks.push(id)
          if (back) returned.push(back)
        }
        for (const event of inputEvents) if (event.state === 'waiting') waiting.push(event.reason)
        return {
          ok: true,
          status: 200,
          text: JSON.stringify({ commands: url.endsWith('/poll') ? commands.splice(0) : [] }),
        }
      },
    },
    prompt: {
      // The answer leaves the draft out.
      fill: async ({ text, mode }: { text: string; mode: string }) => {
        if (dialog) return { isFilled: false, refusal: 'dialog', text: '', cursor: 0 }
        if (mode === 'replace') await put(text, 'plugin')
        return { isFilled: true, text: '', cursor: 0 }
      },
      read: reads,
      submit: () => new Promise(() => {}),
    },
  }
  registerTransport(((name: string, hook: never) => hooks.set(name, hook)) as never, createState())
  const run = (name: string, event: object, next: () => unknown = () => {}) =>
    (hooks.get(name) ?? ((_engine, _event, go) => go()))(engine, event, next)
  const put = async (text: string, kind = 'engine') => {
    composer = text
    await run('prompt.change', { text, cursor: text.length, origin: { kind } })
  }
  await run('session.start', { isInteractive: true, surface: 'terminal' })
  const pass = async (ms = 100) => {
    now += ms
    await tick()
    await tick()
  }
  const armed = async (text: string, duringTurn = false) => {
    commands.push({ id: ++ids, kind: 'arm', submissionId: `m${ids}`, text, duringTurn, unsent, untyped })
    return answered()
  }
  /** A message the module submits itself, which never stands in the composer. */
  const plugin = async (text: string) => {
    commands.push({ id: ++ids, kind: 'submit', submissionId: `m${ids}`, text })
    await pass()
  }
  const answered = async () => {
    for (let i = 0; i < 8 && !acks.includes(ids); i++) await pass()
    return acks.includes(ids)
  }
  const cliUi = {
    reads,
    waiting,
    sent,
    turns,
    returned,
    pass,
    armed,
    plugin,
    answered,
    composer: () => composer,
    key: (text: string) => (composer += text),
    /** Ctrl+U: the CLI reports no key. */
    clear: () => (composer = ''),
    put,
    dialog: (open: boolean) => (dialog = open),
    /** The server gave the armed text up before Enter. */
    giveUp: (never = false) => ((unsent = `m${ids}`), (untyped = never || undefined)),
    async paste(text: string) {
      const images = [...text.matchAll(/\n(\S+\.png)/g)]
      if (text.split('\n').length > 4) {
        pasted.set(++pastes, text)
        await put(`${composer}[Pasted text #${pastes} +${text.split('\n').length - 1} lines]`)
      } else if (images.length) {
        const words = images.reduce((left, [path]) => left.replace(path, ''), text)
        await put(`${composer}${images.map(() => `[Image #${++pastes}] `).join('')}${words}`)
      } else composer += text.replaceAll('\t', '    ')
    },
    async take(): Promise<Prompt> {
      const shown = composer.trim()
      await put('', 'clear')
      return {
        shown,
        text: shown.replace(
          PLACEHOLDER,
          (_all, number) => `\n\n<pasted_content id="ad6f">\n${pasted.get(+number)}\n</pasted_content id="ad6f">\n`,
        ),
      }
    },
    /** Enter; `during` happens while the prompt's hooks run. */
    async enter(refused = false, during?: () => unknown) {
      const prompt = await cliUi.take()
      sent.push(prompt.text)
      await run('prompt.submit', { text: prompt.text, origin: { kind: 'composer' } }, async () => {
        await during?.()
        return refused ? { drop: 'refused' } : { text: prompt.text }
      })
      await pass(0)
      if (refused) await put(composer ? `${composer}\n${prompt.shown}` : prompt.shown)
      return prompt
    },
    /** Enter, then Esc while the hooks run: `next` throws, and the text comes back. */
    async abandon() {
      const { text, shown } = await cliUi.take()
      await cliUi.cut(text)
      await put(composer ? `${composer}\n${shown}` : shown)
    },
    /** The server's delivery: the composer is free, then paste and Enter. */
    async deliver(text: string, refused = false, during?: () => unknown) {
      if (!(await armed(text, inTurn))) return undefined
      await cliUi.paste(text)
      await pass()
      return cliUi.enter(refused, during)
    },
    start(turnId: string, text = sent.at(-1)) {
      inTurn = true
      return run('turn.start', { turnId, text })
    },
    queue: (...prompts: Prompt[]) => (queued = prompts),
    /** Esc before the answer. */
    async stop(turnId: string, prompt: Prompt) {
      const ended = run('turn.complete', { turnId, isAborted: true })
      const again = (shown: string) =>
        shown.replace(PLACEHOLDER, (all, number) => {
          pasted.set(++pastes, pasted.get(+number)!)
          return all.replace(`#${number}`, `#${pastes}`)
        })
      if (!composer) await put([prompt, ...queued].map(({ shown }) => again(shown)).join('\n'))
      await ended
      queued = []
      await pass()
    },
    /** A prompt whose hooks Esc ends. */
    async cut(text: string, turnId?: string) {
      const hooks = cliUi.submit(text, turnId, () => Promise.reject(new Error('user-cancel')))
      await expect(hooks).rejects.toThrow('user-cancel')
    },
    /** The server's stop of one message. */
    async stopMessage(submissionId: string) {
      commands.push({ id: ++ids, kind: 'stop', submissionId })
      await answered()
      return refused.includes(ids) ? 'too late' : 'dropped'
    },
    submit: (text: string, turnId?: string, next: () => unknown = () => ({ text })) =>
      run('prompt.submit', { text, turnId, origin: { kind: 'composer' } }, next),
    complete: (turnId: string, isAborted: boolean) => run('turn.complete', { turnId, isAborted }),
    finish: (turnId: string) => run('turn.complete', { turnId, isAborted: false }),
  }
  return cliUi
}
