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
  const delivery = createInputDelivery()
  const sdk = {
    clock: { now: async () => now },
    prompt: {
      fill: vi.fn(async () => (dialog ? { isFilled: false, refusal: 'dialog' } : { isFilled: true })),
      submit: vi.fn(async () => ({})),
    },
    command: {
      run: vi.fn(async () => {
        dialog = true
      }),
    },
  }
  return {
    state,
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
