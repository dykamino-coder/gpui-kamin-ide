// The mod keeps the CLI's composer free of texts Bridge delivered. The composer here
// does what Claude Code 2.1.354 did when it was driven in a terminal: a refused prompt
// comes back under the draft, a stopped one only into an empty composer, queued ones
// joined, a long paste as its placeholder and an image path as its tag.
import { expect, it, vi } from 'vitest'
import { createState, registerTransport } from '../../cli-mod/hooks/transport.js'
import { CLI_MOD_VERSION } from './cli-mod-transport'

const FILE = '/home/workspace/.bridge-uploads/0f3c/payload/hookfile.txt'
const PLACEHOLDER = /\[Pasted text #\d+ \+\d+ lines\]/
type Prompt = { text: string; shown: string }

async function cli() {
  let now = 1000
  let composer = ''
  let pasted = ''
  let ids = 0
  let unsent: string | undefined
  let inTurn = false
  let queued: Prompt[] = []
  const commands: object[] = []
  const acks: number[] = []
  const waiting: (string | undefined)[] = []
  const sent: string[] = []
  let tick = async () => {}
  const hooks = new Map<string, (engine: unknown, event: object, next: () => unknown) => unknown>()
  const reads = vi.fn(async () => ({ text: composer, cursor: composer.length }))
  const engine = {
    env: { get: async (key: string) => (key.endsWith('CONDITIONS') ? '' : 'bridge') },
    session: { version: async () => ({ version: CLI_MOD_VERSION }) },
    clock: { now: async () => now, every: (_: number, run: typeof tick) => (tick = run) },
    http: {
      fetch: async (url: string, { body }: { body: string }) => {
        const { acks: done = [], inputEvents = [] } = JSON.parse(body)
        for (const { id } of done) acks.push(id)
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
        if (mode === 'replace') composer = text
        return { isFilled: true, text: '', cursor: 0 }
      },
      read: reads,
      submit: async () => ({}),
    },
  }
  registerTransport(((name: string, hook: never) => hooks.set(name, hook)) as never, createState())
  const run = (name: string, event: object, next: () => unknown = () => {}) =>
    (hooks.get(name) ?? ((_engine, _event, go) => go()))(engine, event, next)
  await run('session.start', { isInteractive: true, surface: 'terminal' })
  const pass = async (ms = 100) => {
    now += ms
    await tick()
    await tick()
  }
  const armed = async (text: string, duringTurn = false) => {
    commands.push({ id: ++ids, kind: 'arm', submissionId: `m${ids}`, text, duringTurn, unsent })
    return answered()
  }
  const answered = async () => {
    for (let i = 0; i < 8 && !acks.includes(ids); i++) await pass()
    return acks.includes(ids)
  }
  const cliUi = {
    reads,
    waiting,
    sent,
    pass,
    armed,
    answered,
    composer: () => composer,
    key: (text: string) => (composer += text),
    clear: () => (composer = ''),
    /** The server gave the armed text up before Enter. */
    giveUp: () => (unsent = `m${ids}`),
    paste(text: string) {
      const image = /\n(\S+\.png)/.exec(text)
      if (text.split('\n').length > 4) {
        pasted = text
        composer += `[Pasted text #1 +${text.split('\n').length - 1} lines]`
      } else composer += image ? `[Image #1] ${text.replace(image[0], '')}` : text.replaceAll('\t', '    ')
    },
    take(): Prompt {
      const shown = composer.trim()
      composer = ''
      return {
        shown,
        text: shown.replace(PLACEHOLDER, `\n\n<pasted_content id="ad6f">\n${pasted}\n</pasted_content id="ad6f">\n`),
      }
    },
    /** Enter; `during` happens while the prompt's hooks run. */
    async enter(refused = false, during?: () => unknown) {
      const prompt = cliUi.take()
      sent.push(prompt.text)
      await run('prompt.submit', { text: prompt.text, origin: { kind: 'composer' } }, async () => {
        await during?.()
        return refused ? { drop: 'refused' } : { text: prompt.text }
      })
      await pass(0)
      if (refused) composer = composer ? `${composer}\n${prompt.shown}` : prompt.shown
      return prompt
    },
    /** Enter, then Esc while the hooks run: nothing reports an end of that prompt. */
    abandon() {
      const { text, shown } = cliUi.take()
      void run('prompt.submit', { text, origin: { kind: 'composer' } }, () => new Promise(() => {}))
      composer = shown
    },
    /** The server's delivery: the composer is free, then paste and Enter. */
    async deliver(text: string, refused = false, during?: () => unknown) {
      if (!(await armed(text, inTurn))) return undefined
      cliUi.paste(text)
      await pass()
      return cliUi.enter(refused, during)
    },
    start(turnId: string) {
      inTurn = true
      return run('turn.start', { turnId })
    },
    queue: (...prompts: Prompt[]) => (queued = prompts),
    /** Esc before the answer. */
    async stop(turnId: string, prompt: Prompt) {
      await run('turn.complete', { turnId, isAborted: true })
      if (!composer) composer = [prompt, ...queued].map(({ shown }) => shown).join('\n')
      queued = []
      await pass()
    },
    finish: (turnId: string) => run('turn.complete', { turnId, isAborted: false }),
  }
  return cliUi
}

it.each([
  ['two rows', 'REFUSE one\ntwo'],
  ['an attachment', `REFUSE file\n${FILE}`],
  ['six rows', `REFUSE ${'word '.repeat(90)}`],
  ['a collapsed paste', 'REFUSE\nb\nc\nd\ne\nf'],
  ['an image', 'REFUSE see\n/home/workspace/.bridge-uploads/0f3c/payload/pic.png'],
  ['tabs and blank rows', 'REFUSE\ta\n\n  b — «ц»'],
])('takes a refused message out of the composer: %s', async (_name, text) => {
  const f = await cli()
  await f.deliver(text, true)
  expect(f.composer()).not.toBe('')
  await f.pass()
  expect(f.composer()).toBe('')
  await f.deliver(`next\n${FILE}`)
  expect(f.sent.at(-1)).toBe(`next\n${FILE}`)
})

it('sends the refused message again at once', async () => {
  const f = await cli()
  await f.deliver(`REFUSE\n${FILE}`, true)
  await f.deliver(`REFUSE\n${FILE}`)
  expect(f.sent).toEqual([`REFUSE\n${FILE}`, `REFUSE\n${FILE}`])
})

it('keeps what the person typed while the hooks ran, and the next message waits for it', async () => {
  const f = await cli()
  await f.deliver(`REFUSE\n${FILE}`, true, () => f.key('my own\nwords'))
  await f.pass()
  expect(f.composer()).toBe('my own\nwords')
  expect(await f.armed('next')).toBe(false)
  expect(f.waiting).toContain('draft')
  f.clear()
  expect(await f.answered()).toBe(true)
})

it('types nothing while the hooks of the message before still run', async () => {
  const f = await cli()
  let early: boolean | undefined
  await f.deliver(`REFUSE\n${FILE}`, true, async () => (early = await f.armed('next')))
  expect(early).toBe(false)
  expect(f.composer()).toContain(FILE)
  // The arm sent meanwhile is answered only now, over an empty composer.
  expect(await f.answered()).toBe(true)
  expect(f.composer()).toBe('')
})

it('types nothing while the CLI has not taken the message before from its composer', async () => {
  const f = await cli()
  await f.armed('first')
  f.paste('first')
  const prompt = f.take()
  expect(await f.armed('next')).toBe(false)
  f.key(prompt.shown)
  await f.enter()
  await f.start('a')
  await f.finish('a')
  expect(await f.answered()).toBe(true)
})

it('waits no longer than five seconds for a text the CLI never takes', async () => {
  const f = await cli()
  await f.armed('swallowed')
  expect(await f.armed('next')).toBe(false)
  await f.pass(5000)
  expect(await f.answered()).toBe(true)
})

it('types the next message at once when the one before got no Enter', async () => {
  const f = await cli()
  await f.armed('taken\nback')
  f.paste('taken\nback')
  f.giveUp()
  expect(await f.armed('next')).toBe(true)
  expect(f.composer()).toBe('')
})

it('leaves a refused prompt that was typed in the console', async () => {
  const f = await cli()
  f.key('REFUSE mine')
  await f.enter(true)
  await f.pass()
  expect(f.composer()).toBe('REFUSE mine')
})

it('takes out a message stopped before its answer, with those queued behind it', async () => {
  const f = await cli()
  const first = await f.deliver(`first\n${FILE}`)
  await f.start('a')
  const second = await f.deliver(`second\n${FILE}`)
  const third = await f.deliver('third\nx')
  f.queue(second!, third!)
  await f.stop('a', first!)
  expect(f.composer()).toBe('')
})

it('takes out a message whose hooks Esc left without an answer', async () => {
  const f = await cli()
  await f.armed('slow\nhook')
  f.paste('slow\nhook')
  f.abandon()
  expect(f.composer()).toBe('slow\nhook')
  await f.pass()
  expect(f.composer()).toBe('')
})

it('reads the composer only while a text may come back', async () => {
  const f = await cli()
  await f.deliver('hello\nagain')
  await f.start('a')
  await f.finish('a')
  await f.pass()
  const before = f.reads.mock.calls.length
  for (let i = 0; i < 20; i++) await f.pass()
  expect(f.reads.mock.calls.length).toBe(before)
})
