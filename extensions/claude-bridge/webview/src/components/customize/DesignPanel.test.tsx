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


it('discovers active CSS sizes and updates their values in place', async () => {
  const style = document.body.style
  const find = root.querySelector<HTMLInputElement>('[type=search]')!
  try {
    style.setProperty('--switch-width', '42px')
    await act(() => { find.value = 'switch-width'; find.dispatchEvent(new Event('input')) })
    expect(root.querySelector('dt')?.textContent).toBe('--switch-width')
    expect(root.querySelector('dd')?.textContent).toBe('42px')
    await act(async () => {
      style.setProperty('--switch-width', '50px')
      await Promise.resolve()
    })
    expect(root.querySelector('dd')?.textContent).toBe('50px')
  } finally {
    style.removeProperty('--switch-width')
  }
})

async function pick(label: string) {
  const button = [...root.querySelectorAll('button')].find(node => node.textContent === label)!
  await act(() => button.click())
}

it('can reset the mixed state and replay just the waiting sample', async () => {
  const checkbox = root.querySelector<HTMLInputElement>('[type=checkbox]')!
  expect(checkbox.indeterminate).toBe(true)
  await act(() => checkbox.click())
  expect(checkbox.checked).toBe(true)
  await act(() => root.querySelector<HTMLButtonElement>('[title="Reset sample"]')!.click())
  expect(checkbox.indeterminate).toBe(true)
  await pick('Feedback')
  expect(root.querySelector('[aria-label="Loading…"]')).toBeNull()
  await pick('Loading')
  const first = root.querySelector('[aria-label="Loading…"]')!
  expect(first).toBeTruthy()
  await pick('Loading')
  expect(first.isConnected).toBe(false)
  await pick('Error')
  expect(root.querySelector('[role=alert]')).toBeTruthy()
  await pick('Retry')
  expect(root.querySelector('[role=alert]')).toBeNull()
})

it('edits only a local note and discards a cancelled edit', async () => {
  await pick('Choices')
  expect(root.querySelector('[aria-haspopup=menu]')).toBeTruthy()
  await pick('Open dialog')
  const note = () => root.querySelector<HTMLTextAreaElement>('[role=dialog] textarea')!
  await act(() => { note().value = 'Just a preview'; note().dispatchEvent(new Event('input')) })
  await pick('Apply')
  expect(root.querySelector('[role=status]')?.textContent).toBe('Just a preview')
  await pick('Open dialog')
  await act(() => { note().value = 'Discard'; note().dispatchEvent(new Event('input')) })
  await pick('Cancel')
  expect(root.querySelector('[role=status]')?.textContent).toBe('Just a preview')
})
