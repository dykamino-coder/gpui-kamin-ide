// @vitest-environment jsdom
//! Палитра с полным набором команд и окном на двенадцать строк.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { signal } from '@preact/signals'
import { CommandPalette, type WorkspaceCommand } from './CommandPalette'

const run = vi.fn()
const command = (id: string): WorkspaceCommand => ({ id, title: id, run: () => run(id) })
const commands = signal<WorkspaceCommand[]>([])
const build = vi.fn(() => commands.value)
let root: HTMLElement
const draw = () => act(() => render(<CommandPalette commands={build} />, root))
const show = () => act(() => { window.dispatchEvent(new Event('workspace:command-palette')) })
const key = (key: string) => act(() => {
  document.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }))
})
const find = (selector: string) => document.querySelector<HTMLElement>(selector)!
const input = () => find('[role=combobox]') as HTMLInputElement
const selected = () => find('[aria-selected=true]')
const choice = () => selected().querySelector('.workspace-palette-id')!.textContent
const search = (value: string) => act(() => {
  input().value = value
  input().dispatchEvent(new Event('input', { bubbles: true }))
})
beforeEach(() => {
  root = document.body.appendChild(document.createElement('div'))
  commands.value = [
    ...Array.from({ length: 12 }, (_, i) => command('base.' + i)),
    ...Array.from({ length: 150 }, (_, i) => command('session.switch.' + i)),
    ...['session.pin', 'session.rename', 'session.close'].map(command),
  ]
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(408)
  draw()
})
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

it('does no command work until opened and releases the subscription on close', async () => {
  draw()
  expect(build).not.toHaveBeenCalled()
  show()
  key('ArrowUp')
  expect(choice()).toBe('session.close')
  expect(run).not.toHaveBeenCalled()
  await act(async () => key('Enter'))
  expect(run).toHaveBeenCalledWith('session.close')
  act(() => { commands.value = [] })
  draw()
  expect(build).toHaveBeenCalledTimes(1)
})

it('keeps every keyboard destination mounted with its full list position', () => {
  show()
  expect(find('.workspace-palette-footer').textContent).toContain('165 commands')
  const list = find('[role=listbox]')
  for (const [i, item] of commands.value.entries()) {
    const track = selected().parentElement!
    const top = parseFloat(track.style.paddingTop)
    const bottom = parseFloat(track.style.paddingBottom)
    expect(track.childElementCount).toBeLessThanOrEqual(20)
    expect(top + track.childElementCount * 34 + bottom).toBe(165 * 34)
    expect(i * 34).toBeGreaterThanOrEqual(list.scrollTop)
    expect((i + 1) * 34).toBeLessThanOrEqual(list.scrollTop + list.clientHeight)
    expect(choice()).toBe(item.id)
    expect(document.getElementById(input().getAttribute('aria-activedescendant')!)).toBe(selected())
    expect(selected().getAttribute('aria-posinset')).toBe(String(i + 1))
    expect(selected().getAttribute('aria-setsize')).toBe('165')
    key('ArrowDown')
  }
  expect(choice()).toBe('base.0')
  expect(build).toHaveBeenCalledTimes(1)
})

it('runs each filtered session by its own id and resets an empty result', async () => {
  for (let i = 0; i < 150; i++) {
    show()
    search('SWITCH.' + i)
    await act(async () => key('Enter'))
    expect(run).toHaveBeenNthCalledWith(i + 1, 'session.switch.' + i)
  }
  show()
  search('absent')
  expect(input().hasAttribute('aria-activedescendant')).toBe(false)
  search('switch')
  expect(choice()).toBe('session.switch.0')
  expect(selected().getAttribute('aria-setsize')).toBe('150')
})

it('follows the id, then the nearest surviving position and latest handler', () => {
  show()
  key('ArrowDown')
  act(() => { commands.value = [command('insert'), ...commands.value] })
  expect(choice()).toBe('base.1')
  act(() => { commands.value = commands.value.filter(c => c.id !== 'base.1') })
  expect(choice()).toBe('base.2')
  act(() => { commands.value = [{ ...command('base.2'), run: () => run('updated') }] })
  key('Enter')
  expect(run).toHaveBeenCalledWith('updated')
})

it('keeps selection visible on scroll and ignores mouse entry without movement', () => {
  show()
  const list = find('[role=listbox]')
  act(() => { list.scrollTop = 3400; list.dispatchEvent(new Event('scroll')) })
  expect(selected().getAttribute('aria-posinset')).toBe('101')
  const next = find('[aria-posinset="102"]')
  act(() => { next.dispatchEvent(new MouseEvent('mouseenter')) })
  expect(selected()).not.toBe(next)
  function move(dx: number) {
    const event = new MouseEvent('mousemove', { bubbles: true })
    Object.defineProperties(event, { movementX: { value: dx }, movementY: { value: 0 } })
    act(() => { next.dispatchEvent(event) })
  }
  move(0)
  expect(selected()).not.toBe(next)
  move(1)
  expect(selected()).toBe(next)
})

it('keeps the last page in place on a quick reversal and returns to the start on search', () => {
  show()
  const list = find('[role=listbox]')
  key('ArrowUp')
  const bottom = list.scrollTop
  expect(bottom).toBe(153 * 34)
  key('ArrowUp')
  expect(list.scrollTop).toBe(bottom)
  search('switch')
  expect(list.scrollTop).toBe(0)
  expect(choice()).toBe('session.switch.0')
})

it('blocks repeated Enter while a command is pending', async () => {
  let finish!: () => void
  run.mockReturnValueOnce(new Promise<void>(resolve => { finish = resolve }))
  show()
  key('Enter')
  key('Enter')
  expect(run).toHaveBeenCalledTimes(1)
  await act(async () => finish())
})

it('says where a chat is instead of its number, and does not find it by the number', () => {
  act(() => { commands.value = [{ ...command('session.switch.7fe4'), title: 'Invoices', place: 'shop' }, { ...command('session.switch.0aa1'), title: 'Notes', place: '' }] })
  show()
  const places = () => [...document.querySelectorAll('.workspace-palette-id')].map(el => el.textContent)
  expect(places()).toEqual(['shop', ''])
  search('7fe4')
  expect(places()).toEqual([])
  search('shop')
  expect(places()).toEqual(['shop'])
})
