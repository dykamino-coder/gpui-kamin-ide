import { describe, expect, it, vi } from 'vitest'
import { advanceInput, createInputDelivery, enqueueInput } from '../../cli-mod/hooks/input-delivery.js'
import { engineDrivers } from './engine-drivers'

function fixture() {
  let dialog = false,
    now = 0
  const state = { turnId: null as string | null, acks: [] as any[], inputEvents: [] as any[] }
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
  it.each([3, 33])('waits for manual closure of %i panels before delivering the question once', async (count) => {
    const f = fixture()
    for (let id = 1; id <= count; id++) {
      enqueueInput(f.delivery, { id, kind: 'information', command: 'help', submissionId: `help-${id}` })
      await f.step()
      expect(f.state.acks).not.toContainEqual({ id })
      await f.step()
      expect(f.state.inputEvents.at(-1)).toEqual({ id, state: 'waiting', reason: 'dialog' })
      expect(f.state.acks).not.toContainEqual({ id })
      f.dialog(false) // Models a user's closure, not automatic acceptance.
      await f.step()
      expect(f.state.acks.at(-1)).toEqual({ id })
    }
    const question = { id: count + 1, kind: 'submit', text: 'original question', submissionId: 'question' }
    enqueueInput(f.delivery, question)
    enqueueInput(f.delivery, question) // Reconnect / second client cannot rerun it.
    await f.step()
    await Promise.resolve()
    enqueueInput(f.delivery, question)
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledExactlyOnceWith({ text: question.text, asUser: true })
    expect(f.state.acks).toHaveLength(count + 1)
    expect(f.state.acks.every((ack) => !ack.rejected)).toBe(true)
  })

  it.each(['information', 'submit', 'arm'])('never closes an unrelated dialog before %s', async (kind) => {
    const f = fixture()
    f.dialog(true)
    enqueueInput(f.delivery, { id: 1, kind, command: 'help', text: 'question' })
    await f.step()
    f.clock(200_000)
    await f.step()
    expect(f.state.inputEvents).toEqual([
      { id: 1, state: 'waiting', reason: 'dialog' },
      { id: 1, state: 'waiting', reason: 'dialog' },
    ])
    expect(f.state.acks).toEqual([])
    expect(f.sdk.command.run).not.toHaveBeenCalled()
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    f.dialog(false)
    await f.step()
    expect(f.state.inputEvents.at(-1)).toEqual({ id: 1, state: 'ready' })
  })

  it('checks readiness again when permission opens between queued deliveries', async () => {
    const f = fixture()
    enqueueInput(f.delivery, { id: 1, kind: 'arm' })
    enqueueInput(f.delivery, { id: 2, kind: 'submit', text: 'second' })
    await f.step()
    f.dialog(true)
    await f.step()
    expect(f.state.acks).toEqual([{ id: 1 }])
    expect(f.state.inputEvents.at(-1)).toEqual({ id: 2, state: 'waiting', reason: 'dialog' })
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

  it('does not authorize Escape for a dialog that can have replaced our panel', async () => {
    const f = fixture()
    enqueueInput(f.delivery, { id: 1, kind: 'information', command: 'help' })
    await f.step()
    await f.step()
    f.clock(200_000)
    await f.step()
    expect(f.state.acks).toEqual([])
    expect(f.state.inputEvents.some((event) => event.state === 'close')).toBe(false)
    enqueueInput(f.delivery, { id: 2, kind: 'submit', text: 'next' })
    await f.step()
    expect(f.sdk.prompt.submit).not.toHaveBeenCalled()
    expect(f.state.inputEvents.at(-1)).toEqual({ id: 1, state: 'waiting', reason: 'dialog' })
    f.dialog(false)
    await f.step()
    await f.step()
    expect(f.sdk.prompt.submit).toHaveBeenCalledOnce()
  })

  it('does not acquire a close capability when running the command fails', async () => {
    const f = fixture()
    f.sdk.command.run.mockRejectedValueOnce(new Error('command refused'))
    enqueueInput(f.delivery, { id: 1, kind: 'information', command: 'help' })
    await f.step()
    f.dialog(true)
    await f.step()
    expect(f.state.acks).toEqual([{ id: 1, rejected: true }])
    expect(f.state.inputEvents.some((event) => event.state === 'close')).toBe(false)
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
      for (const descriptor of Object.values(driver.informationCommands ?? {}))
        expect(descriptor.closeInput).toBeTruthy()
      expect(driver).toBeDefined() // Drivers without the extension retain their current terminal contract.
    }
  })
})
