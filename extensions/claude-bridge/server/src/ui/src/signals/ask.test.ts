import { expect, it } from 'vitest'
import { ask, asked, tell } from './ask'

it('agrees only on the agreeing button and closes with the answer', async () => {
  const agreed = ask({ title: 'Delete?', text: 'It is gone for good.', action: 'Delete' })
  expect(asked.value).toMatchObject({ title: 'Delete?', action: 'Delete' })
  asked.value!.answer(true)
  expect(await agreed).toBe(true)
  expect(asked.value).toBeNull()
})

it('declines a question that another one replaces, so its action never runs', async () => {
  const first = ask({ title: 'First?', text: '', action: 'Delete' })
  tell('Failed', 'HTTP 500')
  expect(await first).toBe(false)
  expect(asked.value).toMatchObject({ title: 'Failed', text: 'HTTP 500' })
  expect(asked.value!.action).toBeUndefined()
  asked.value!.answer(false)
  expect(asked.value).toBeNull()
})
