// Claude's Bridge module (cli-mod/hooks/transport.js) and the server's side of it,
// joined without a socket: the module's requests go straight to the server.
import { afterEach, expect, vi } from 'vitest'
import { Readable } from 'node:stream'
import { CLI_MOD_VERSION, CliModTransport } from './cli-mod-transport'
import { createState } from '../../cli-mod/hooks/exchange.js'
import { registerTransport } from '../../cli-mod/hooks/transport.js'
import { SessionCliControl } from './session-cli-control'
import type { PtySession } from '../types/pty'

vi.mock('./session-io', () => ({
  sendToClient: (ws: { send(frame: unknown): void }, frame: unknown) => ws.send(frame),
}))
vi.mock('./session-input-coordinator', async (original) => ({
  ...(await original<typeof import('./session-input-coordinator')>()),
  getSessionInputSnapshot: () => ({
    rawInputDirty: false,
    activeKind: null,
    queuedSubmissions: 0,
    pendingMaintenance: [],
  }),
}))

const transports: CliModTransport[] = []
const controls: SessionCliControl[] = []
afterEach(() => {
  controls.splice(0).forEach((control) => control.close())
  transports.splice(0).forEach((transport) => transport.dispose())
  vi.restoreAllMocks()
})

export async function fixture(client = false, extra: Partial<PtySession> = {}) {
  let now = Date.now()
  vi.spyOn(Date, 'now').mockImplementation(() => now)
  const transport = new CliModTransport('session-a')
  transports.push(transport)
  const frames: Array<{ type: string; id?: string; state?: string; uuid?: string }> = []
  const control = client
    ? new SessionCliControl(
        {
          id: 'session-a',
          state: 'running',
          ws: { send: (frame: (typeof frames)[number]) => frames.push(frame) },
          pty: { write: vi.fn((data: string) => void (data === '\r' && enter())) },
          ...extra,
        } as unknown as PtySession,
        transport,
      )
    : undefined
  if (control) controls.push(control)
  const requests: string[] = []
  let loseCommands = false
  const fetch = vi.fn(async (url: string, options: { body: string }) => {
    const route = new URL(url).pathname
    requests.push(route)
    return new Promise<{ ok: boolean; status: number; text: string }>((resolve, reject) => {
      const req = Object.assign(Readable.from([Buffer.from(options.body)]), { method: 'POST', url: route })
      let status = 0
      const res = {
        writableEnded: false,
        once: () => res,
        on: () => res,
        writeHead(code: number) {
          status = code
          return res
        },
        end(text = '') {
          res.writableEnded = true
          if (loseCommands && JSON.parse(text || '{}').commands?.length) {
            loseCommands = false
            reject(new Error('CLI paused before receiving the poll response'))
            return res
          }
          resolve({ ok: status === 200, status, text })
          return res
        },
      }
      ;(transport as unknown as { server: import('node:http').Server }).server.emit('request', req, res)
    })
  })
  let tick: () => Promise<void>
  let dialog = false
  let box = ''
  /** What the CLI is given as a prompt, by the plugin or with Enter, and its answer. */
  const submit = vi.fn<(prompt: { text: string; asUser?: boolean }) => Promise<object>>(async () => ({}))
  /** How each text stood in the composer when Enter came. */
  const entered: string[] = []
  type Hook = (engine: unknown, event: unknown, next: (event: { text: string }) => unknown) => unknown
  /** Enter: the CLI empties its composer, says so, and takes the text without the blanks behind it.
   *  A prompt it does not take it puts back there. */
  const enter = async () => {
    const text = box.trimEnd()
    if (!text) return
    entered.push(box)
    box = ''
    hooks.get('prompt.change')!(engine, { text: '', origin: { kind: 'clear' } }, () => {})
    const change = hooks.get('prompt.submit')!
    const answer = await change(engine, { text, origin: { kind: 'composer' } }, ({ text }) => submit({ text }))
    if (!(answer as { drop?: string }).drop) return
    box = text
    hooks.get('prompt.change')!(engine, { text, origin: { kind: 'engine' } }, () => {})
  }
  const hooks = new Map<string, Hook>()
  const state = createState()
  registerTransport((name: string, hook: Hook) => hooks.set(name, hook), state)
  const engine = {
    http: { fetch },
    env: { get: async (key: string) => (key === 'BRIDGE_CLI_MOD_SESSION' ? 'session-a' : 'socket') },
    session: { version: async () => ({ version: CLI_MOD_VERSION }) },
    clock: {
      now: async () => now,
      every: (_ms: number, callback: typeof tick) => {
        tick = callback
      },
    },
    prompt: {
      fill: async ({ text, mode }: { text: string; mode: string }) => {
        if (dialog) return { isFilled: false, refusal: 'dialog' }
        if (mode === 'replace') box = text
        return { isFilled: true }
      },
      read: async () => ({ text: box, cursor: 0 }),
      submit,
    },
  }
  await hooks.get('session.start')!(engine, { isInteractive: true, surface: 'terminal' }, () => {})
  return {
    transport,
    submit,
    entered,
    requests,
    state,
    control,
    frames,
    loseCommands: () => {
      loseCommands = true
    },
    tick: async () => {
      await tick()
      // What the module reports on its own, at an event of the CLI, arrives too.
      await new Promise((resolve) => setImmediate(resolve))
    },
    turn: (turnId: string, text?: string) => hooks.get('turn.start')!(engine, { turnId, text }, () => {}),
    run: (name: string, event: object, next: () => unknown = () => {}) => {
      const { text, origin } = event as { text?: string; origin?: { kind?: string } }
      if (name === 'prompt.change') box = text ?? ''
      if (name === 'prompt.submit' && origin?.kind === 'composer') box = ''
      return hooks.get(name)!(engine, event, next as () => void)
    },
    composer: () => engine.prompt.read(),
    /** Text the CLI reports no change for, as with Backspace. */
    compose: (text: string) => void (box = text),
    dialog: (value: boolean) => {
      dialog = value
    },
    pass: (ms: number) => {
      now += ms
    },
    expire: () => {
      now += 4000
      expect(transport.healthy()).toBe(false)
    },
  }
}
