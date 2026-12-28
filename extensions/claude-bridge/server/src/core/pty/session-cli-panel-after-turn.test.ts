import { expect, it } from 'vitest'
import type { PtySession } from '../types/pty'
import type { CliModTransport } from './cli-mod-transport'
import { SessionCliControl } from './session-cli-control'

// A panel opened during a turn (/cost) stays open after it. The mod names it
// once, during the turn, and the end of the turn took that word for the turn's
// own question: the chat showed an idle CLI whose panel held every message.
function fixture() {
  const sent: { type: string; isWorking?: boolean; waiting?: boolean }[] = []
  const session = {
    id: 'panel',
    state: 'running',
    pty: { write() {}, onData: () => ({ dispose() {} }) },
    ws: { readyState: 1, bufferedAmount: 0, send: (frame: string) => sent.push(JSON.parse(frame)) },
  } as unknown as PtySession
  const mod = {
    healthy: () => true,
    whenEmpty: () => {},
    onTurn() {},
    onUnavailable() {},
    onUncertain() {},
  } as unknown as CliModTransport
  const control = new SessionCliControl(session, mod)
  const shown = () => {
    const { isWorking, waiting } = sent.filter((frame) => frame.type === 'session:activity').at(-1)!
    return { isWorking, waiting }
  }
  return { control, mod, shown }
}

it.each([
  ['the mod', (f: ReturnType<typeof fixture>) => f.mod.onTurn(null)],
  [
    'the mod, then the terminal',
    (f: ReturnType<typeof fixture>) => (f.mod.onTurn(null), f.control.nativeStatus('done')),
  ],
  [
    'the terminal, then the mod',
    (f: ReturnType<typeof fixture>) => (f.control.nativeStatus('done'), f.mod.onTurn(null)),
  ],
])('keeps naming a panel opened during the turn after it ended: %s', (_by, end) => {
  const f = fixture()
  try {
    f.mod.onTurn('turn-a')
    f.control.nativeStatus('working')
    f.mod.onInputState('dialog')
    end(f)
    expect(f.shown()).toEqual({ isWorking: false, waiting: true })
    f.mod.onInputState('ready')
    expect(f.shown()).toEqual({ isWorking: false, waiting: false })
  } finally {
    f.control.close()
  }
})

it('forgets the panel with the CLI process that showed it', () => {
  const f = fixture()
  try {
    f.mod.onTurn(null)
    f.mod.onInputState('dialog')
    f.mod.onUnavailable()
    f.control.nativeStatus('idle')
    expect(f.shown()).toEqual({ isWorking: false, waiting: false })
  } finally {
    f.control.close()
  }
})
