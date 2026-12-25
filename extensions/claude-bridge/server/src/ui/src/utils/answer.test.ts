import { expect, it } from 'vitest'
import { createAnswer } from './answer'

it('shows the answer of the last question, whatever comes first', async () => {
  const answers: Record<string, (value: string) => void> = {}
  const { shown, ask } = createAnswer((name: string) => new Promise<string>((resolve) => (answers[name] = resolve)))
  const day = ask('day')
  const year = ask('year')
  answers.year!('yearly')
  await year
  answers.day!('daily')
  await day
  expect(shown.value).toEqual({ value: 'yearly', loading: false, failed: false })
})

it('tells a failure from an empty answer and forgets it with the next one', async () => {
  let fail = true
  const { shown, ask } = createAnswer(async () => {
    if (fail) throw new Error('offline')
    return []
  })
  await ask()
  expect(shown.value).toEqual({ value: null, loading: false, failed: true })
  fail = false
  await ask()
  expect(shown.value).toEqual({ value: [], loading: false, failed: false })
})
