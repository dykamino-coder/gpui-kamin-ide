import { describe, expect, it, vi } from 'vitest'
import { advanceInput, createInputDelivery, enqueueInput } from '../../cli-mod/hooks/input-delivery.js'
import { engineDrivers } from './engine-drivers'

function fixture() {
  let dialog = false,
    now = 0
  const state = {
    turnId: null as string | null,
    acks: [] as any[],
    inputEvents: [] as any[],
    inputObservations: [] as any[],
  }
  // Claude 2.1.336 drains only entersTurn prompts at an in-turn step.
  // Native prompt.submit sets entersTurn only for wait:false.
  const currentTurn: string[] = [],
    nextTurn: string[] = []
  const delivery = createInputDelivery()
  const sdk = {
    clock: { now: async () => now },
    prompt: {
      fill: vi.fn(async () => (dialog ? { isFilled: false, refusal: 'dialog' } : { isFilled: true })),
      read: async () => ({ text: '', cursor: 0 }),
      submit: vi.fn(async (prompt: { text: string; wait?: boolean }) => {
        ;(state.turnId && prompt.wait !== false ? nextTurn : currentTurn).push(prompt.text)
        return {}
      }),
    },
    command: {
      run: vi.fn(async () => {
        dialog = true
      }),
    },
  }
  return {
    state,
    currentTurn,
    nextTurn,
    delivery,
    sdk,
    step: () => advanceInput(sdk, delivery, state),
    dialog: (value: boolean) => {
      dialog = value
    },
    clock: (value: number) => {
      now = value
    },
  }
}

describe('input ownership and fresh readiness', () => {
  it('steers during the same running turn once without reporting idle or aborting', async () => {
    const f = fixture()
    f.state.turnId = 'ongoing'
    const command = { id: 9, kind: 'steer', text: 'Include the checksum' }
    enqueueInput(f.delivery, command)
    await f.step()
    enqueueInput(f.delivery, command)
    await f.step()
    expect(f.currentTurn).toEqual([command.text])
    expect(f.nextTurn).toEqual([])
    expect(f.sdk.prompt.submit).toHaveBeenCalledExactlyOnceWith({ text: command.text, asUser: true, wait: false })
    expect(f.state.turnId).toBe('ongoing')
    expect(f.state.acks).toEqual([{ id: 9 }])
    expect(f.state.inputEvents.some((event) => event.state === 'ready')).toBe(false)
    expect(f.state.inputObservations).toEqual([{ sequence: 1, state: 'turn' }])
  })

  it('finds the composer free for a command during a turn, and not while a dialog is open', async () => {
    const f = fixture()
    f.state.turnId = 'ongoing'
    f.dialog(true)
    enqueueInput(f.delivery, { id: 9, kind: 'arm', submissionId: 'cost', duringTurn: true })
    await f.step()
    expect(f.state.acks).toEqual([])
    f.dialog(false)
    await f.step()
    expect(f.state.acks).toEqual([{ id: 9 }])
    expect(f.state.inputEvents.some((event) => event.state === 'ready')).toBe(false)
    enqueueInput(f.delivery, { id: 10, kind: 'arm', submissionId: 'compact' })
    await f.step()
    expect(f.state.acks).toEqual([{ id: 9 }])
  })

  it('does not steer through a permission dialog', async () => {
    const f = fixture()
    f.state.turnId = 'ongoing'
    f.dialog(true)
    enqueueInput(f.delivery, { id: 9, kind: 'steer', text: 'Include the checksum' })
    await f.step()
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    f.dialog(false)
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledOnce()
    expect(f.state.inputEvents.some((event) => event.state === 'ready')).toBe(false)
  })

  it.each(['submit', 'arm'])('never closes an unrelated dialog before %s', async (kind) => {
    const f = fixture()
    f.dialog(true)
    enqueueInput(f.delivery, { id: 1, kind, text: 'question' })
    await f.step()
    f.clock(200_000)
    await f.step()
    expect(f.state.inputEvents).toEqual([
      { id: 1, state: 'waiting', reason: 'dialog', sequence: 1 },
      { id: 1, state: 'waiting', reason: 'dialog', sequence: 1 },
    ])
    expect(f.state.acks).toEqual([])
    expect(f.sdk.command.run).not.toHaveBeenCalled()
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    f.dialog(false)
    await f.step()
    expect(f.state.inputEvents.at(-1)).toMatchObject({ id: 1, state: 'ready', sequence: 2 })
  })

  it('observes manual dialog closure even without an input job', async () => {
    const f = fixture()
    f.dialog(true)
    await f.step()
    await f.step()
    f.dialog(false)
    await f.step()
    expect(f.state.inputObservations).toEqual([
      { sequence: 1, state: 'dialog' },
      { sequence: 2, state: 'ready' },
    ])
    expect(f.sdk.prompt.fill).toHaveBeenCalledWith({ text: '', mode: 'insert' })
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
  })

  it('submits the same ID once across reconnect and two clients', async () => {
    const f = fixture()
    const question = { id: 1, kind: 'submit', text: 'original question', submissionId: 'question' }
    enqueueInput(f.delivery, question)
    enqueueInput(f.delivery, question)
    await f.step()
    enqueueInput(f.delivery, question)
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledExactlyOnceWith({ text: question.text, asUser: true })
    expect(f.state.acks).toEqual([{ id: 1 }])
  })

  it('checks readiness again when permission opens between queued deliveries', async () => {
    const f = fixture()
    enqueueInput(f.delivery, { id: 1, kind: 'arm' })
    enqueueInput(f.delivery, { id: 2, kind: 'submit', text: 'second' })
    await f.step()
    f.dialog(true)
    await f.step()
    expect(f.state.acks).toEqual([{ id: 1 }])
    expect(f.state.inputEvents.at(-1)).toMatchObject({ id: 2, state: 'waiting', reason: 'dialog' })
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
  })

  it('keeps a known running turn and its permission dialog beyond the missing-signal deadline', async () => {
    const f = fixture()
    f.state.turnId = 'turn'
    enqueueInput(f.delivery, { id: 1, kind: 'submit', text: 'next' })
    await f.step()
    f.clock(200_000)
    await f.step()
    expect(f.state.acks).toEqual([])
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    f.state.turnId = null
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledOnce()
  })

  it('holds a prompt while a local command runs without a turn, and reports both ends', async () => {
    const f = fixture()
    const state = f.state as typeof f.state & { commands: number }
    await f.step()
    state.commands = 1
    enqueueInput(f.delivery, { id: 1, kind: 'submit', text: 'next' })
    await f.step()
    f.clock(200_000)
    await f.step()
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    expect(f.state.acks).toEqual([])
    expect(f.state.inputEvents.at(-1)).toMatchObject({ state: 'waiting', reason: 'command' })
    state.commands = 0
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledOnce()
    expect(f.state.inputObservations.map((seen) => seen.state)).toEqual(['ready', 'command', 'ready'])
  })

  it('tells a stopped session from any other refusal of a prompt', async () => {
    const f = fixture()
    f.sdk.prompt.submit
      .mockResolvedValueOnce({ drop: 'the session was stopped and nobody has sent input since' })
      .mockResolvedValueOnce({ drop: 'another plugin refused it' })
    for (const id of [1, 2]) {
      enqueueInput(f.delivery, { id, kind: 'submit', text: 'question' })
      await f.step()
    }
    await vi.waitFor(() => expect(f.state.acks).toHaveLength(2))
    expect(f.state.acks).toEqual([
      { id: 1, rejected: true, stopped: true },
      { id: 2, rejected: true },
    ])
  })

  it('bounds a missing composer without calling it a confirmed user wait', async () => {
    const f = fixture()
    f.sdk.prompt.fill.mockImplementation(async () => ({ isFilled: false, refusal: 'no_composer' }))
    enqueueInput(f.delivery, { id: 1, kind: 'submit', text: 'question' })
    await f.step()
    f.clock(30_000)
    await f.step()
    expect(f.state.inputEvents).toEqual([])
    expect(f.state.acks).toEqual([{ id: 1, rejected: true }])
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
  })

  it('gets informational surfaces from registered drivers without an engine-name branch', () => {
    for (const driver of engineDrivers()) {
      for (const descriptor of Object.values(driver.informationCommands ?? {})) expect(descriptor.opensPanel).toBe(true)
      expect(driver).toBeDefined() // Drivers without the extension retain their current terminal contract.
    }
  })
})
