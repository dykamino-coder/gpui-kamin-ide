// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { ConfirmModalHost } from './ConfirmModalHost'

type Show = (o: { title: string; bodyHtml: string; confirmLabel?: string }) => Promise<boolean>
const show = (): Show => (window as unknown as { __showConfirmModal: Show }).__showConfirmModal
const settled = async <T,>(p: Promise<T>): Promise<T | 'pending'> =>
  Promise.race([p, new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 20))])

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

const button = (label: string) =>
  [...document.querySelectorAll('button')].find((b) => b.textContent?.trim() === label) as HTMLButtonElement

it('every request gets an answer: confirm, cancel, a newer request, or the host going away', async () => {
  let asked!: Promise<boolean>
  await act(() => { asked = show()({ title: 'Remove?', bodyHtml: 'x', confirmLabel: 'Remove' }) })
  await act(() => button('Cancel').click())
  expect(await settled(asked)).toBe(false)

  let first!: Promise<boolean>
  let second!: Promise<boolean>
  await act(() => { first = show()({ title: 'A', bodyHtml: 'a', confirmLabel: 'Remove' }) })
  await act(() => { second = show()({ title: 'B', bodyHtml: 'b', confirmLabel: 'Remove' }) })
  expect(await settled(first), 'a replaced request is declined').toBe(false)
  await act(() => button('Remove').click())
  expect(await settled(second)).toBe(true)

  let orphan!: Promise<boolean>
  await act(() => { orphan = show()({ title: 'C', bodyHtml: 'c', confirmLabel: 'Remove' }) })
  const published = show()
  await act(() => render(null, root))
  expect(await settled(orphan), 'the host unmounting declines what it showed').toBe(false)
  expect((window as unknown as { __showConfirmModal?: Show }).__showConfirmModal, 'the handler leaves with its owner').not.toBe(published)
})
