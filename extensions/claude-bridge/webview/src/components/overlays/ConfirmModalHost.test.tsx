// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { askToConfirm } from '../../signals/confirm'
import { ConfirmModalHost } from './ConfirmModalHost'

const settled = async <T,>(p: Promise<T>): Promise<T | 'pending'> =>
  Promise.race([p, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 20))])
const ask = async (title: string): Promise<{ answer: Promise<boolean> }> => {
  let answer!: Promise<boolean>
  await act(() => { answer = askToConfirm({ title, text: `<b>${title}</b>`, confirmLabel: 'Remove' }) })
  return { answer }
}

let root: HTMLDivElement
beforeEach(async () => {
  root = document.createElement('div')
  document.body.append(root)
  await act(() => render(<ConfirmModalHost />, root))
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
})

const dialogs = () => [...document.querySelectorAll<HTMLElement>('[role=dialog]')]
const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement

it('every request gets an answer: confirm, cancel, a newer request, or the host going away', async () => {
  const asked = await ask('Remove?')
  await act(() => button('Cancel').click())
  expect(await settled(asked.answer)).toBe(false)

  const first = await ask('A')
  const second = await ask('B')
  expect(await settled(first.answer), 'a replaced request is declined').toBe(false)
  expect(dialogs().map(one => one.querySelector('p')!.textContent)).toEqual(['<b>B</b>'])
  await act(() => button('Remove').click())
  expect(await settled(second.answer)).toBe(true)

  const orphan = await ask('C')
  await act(() => render(null, root))
  expect(await settled(orphan.answer), 'the host unmounting declines what it showed').toBe(false)
})

it('shows one window when its root is hidden behind another one, and after that one has gone', async () => {
  root.hidden = true
  const front = document.createElement('div')
  document.body.append(front)
  await act(() => render(<ConfirmModalHost />, front))
  const asked = await ask('Remove?')
  expect(dialogs()).toHaveLength(1)
  expect(dialogs()[0]!.closest('[hidden]')).toBeNull()
  await act(() => button('Remove').click())
  expect(await settled(asked.answer)).toBe(true)

  await act(() => render(null, front))
  front.remove()
  const again = await ask('Delete session?')
  expect(dialogs()).toHaveLength(1)
  await act(() => button('Cancel').click())
  expect(await settled(again.answer)).toBe(false)
})
