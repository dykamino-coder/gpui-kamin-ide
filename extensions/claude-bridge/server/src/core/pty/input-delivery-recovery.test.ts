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
      read: async () => ({ text: '', cursor: 0 }),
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

it('repeats to a waiting message what the CLI does: the compaction too', async () => {
  let now = 0
  const state = {
    turnId: 'turn',
    compacting: true,
    acks: [],
    inputEvents: [] as Array<{ reason?: string }>,
    inputObservations: [] as Array<{ state: string }>,
  }
  const delivery = createInputDelivery()
  const sdk = { clock: { now: async () => now }, prompt: { fill: async () => ({ isFilled: true }), submit: vi.fn() } }
  enqueueInput(delivery, { id: 1, kind: 'submit', text: 'next' }, state)
  for (; now < 3000; now += 1000) await advanceInput(sdk, delivery, state)
  state.compacting = false
  await advanceInput(sdk, delivery, state)
  expect(state.inputObservations.map((seen) => seen.state)).toEqual(['compacting', 'turn'])
  expect(state.inputEvents.map((event) => event.reason)).toEqual(['compacting', 'compacting', 'compacting', 'turn'])
  expect(sdk.prompt.submit).not.toHaveBeenCalled()
})
