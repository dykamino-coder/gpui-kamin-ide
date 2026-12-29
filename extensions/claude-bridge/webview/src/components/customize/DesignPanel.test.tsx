// @vitest-environment jsdom
// The catalogue renders real components and has no backend side effects.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { DesignPanel } from './DesignPanel'

const root = document.createElement('div')
beforeEach(async () => {
  document.body.append(root)
  await act(() => render(<DesignPanel />, root))
})
afterEach(async () => {
  await act(() => render(null, root))
  root.remove()
})

it('lets the operator exercise disabled and error states', async () => {
  const name = root.querySelector<HTMLInputElement>('#sample-name')!
  await act(() => root.querySelector<HTMLButtonElement>('[role=switch]')!.click())
  expect(name.disabled).toBe(true)
  await act(() => root.querySelector<HTMLButtonElement>('[role=switch]')!.click())
  await act(() => { name.value = ''; name.dispatchEvent(new Event('input')) })
  expect(root.textContent).toContain('Enter a name')
})

it('searches live tokens across groups and unmounts unrelated samples', async () => {
  document.body.style.setProperty('--fs-md', '15px')
  const find = root.querySelector<HTMLInputElement>('[type=search]')!
  await act(() => { find.value = 'fs-md'; find.dispatchEvent(new Event('input')) })
  expect(root.querySelector('dt')?.textContent).toBe('--fs-md')
  expect(root.querySelector('dd')?.textContent).toContain('15px')
  expect(root.querySelector('#sample-name')).toBeNull()
  document.body.style.removeProperty('--fs-md')
})
