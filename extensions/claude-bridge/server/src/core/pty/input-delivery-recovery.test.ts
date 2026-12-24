import { expect, it, vi } from 'vitest'
import { advanceInput, createInputDelivery, enqueueInput } from '../../cli-mod/hooks/input-delivery.js'

it.each([false, true])('replays a completed receipt without submitting again, rejected=%s', async (rejected) => {
  const state = {
    turnId: null,
    acks: [] as Array<{ id: number; rejected?: boolean }>,
    inputEvents: [],
    inputObservations: [],
  }
  const delivery = createInputDelivery()
  let finish!: (value: object) => void
  const sdk = {
    clock: { now: async () => 1 },
    prompt: {
      fill: async () => ({ isFilled: true }),
      submit: vi.fn(
        () =>
          new Promise<object>((resolve) => {
            finish = resolve
          }),
      ),
    },
  }
  const command = { id: 1, kind: 'submit', text: 'same command' }
  enqueueInput(delivery, command, state)
  await advanceInput(sdk, delivery, state)
  // A recovered server can resend while the SDK promise is still pending.
  enqueueInput(delivery, command, state)
  await advanceInput(sdk, delivery, state)
  expect(sdk.prompt.submit).toHaveBeenCalledOnce()
  finish(rejected ? { drop: 'not accepted' } : {})
  await Promise.resolve()
  const original = state.acks.splice(0)
  expect(original).toEqual([{ id: 1, ...(rejected ? { rejected: true } : {}) }])
  enqueueInput(delivery, command, state)
  await advanceInput(sdk, delivery, state)
  expect(state.acks).toEqual(original)
  expect(sdk.prompt.submit).toHaveBeenCalledOnce()
})
