// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { activeTabId, tabs } from '../signals/tabs'
import { terminalRegistry } from '../signals/terminal-registry'
import { choseField, listenForChatReturn } from './chat-focus'

const shim = new Function('V', 'd', 'fetch', readFileSync('../../../crates/shell/src/host/webview_takes.js', 'utf8'))
const page = window as unknown as { __kaminPut(n: number, chat: string, text: string): void }
const said: unknown[] = []
const field = () => document.querySelector<HTMLTextAreaElement>('#prompt-input')!
const input = vi.fn()
let stop: () => void
beforeEach(() => {
  tabs.value = [{ id: 'tab', nativeSessionId: 'a' }] as never
  activeTabId.value = 'tab'
  document.body.innerHTML = '<div class="input-bar"><textarea id="prompt-input">older</textarea></div>'
  terminalRegistry.set('tab', { terminal: { input } } as never)
  stop = listenForChatReturn()
  shim('claudeBridgeChat', 1, async (_: string, opts: { body: string }) => { said.push(JSON.parse(opts.body)) })
})
afterEach(() => {
  stop()
  said.length = 0
  input.mockClear()
  terminalRegistry.clear()
  localStorage.clear()
  document.body.replaceChildren()
})
const console_ = () => document.body.insertAdjacentHTML('beforeend',
  '<div data-chat-console="zen"><div class="xterm"><textarea class="xterm-helper-textarea"></textarea></div></div>')
const answer = (n: number, has: boolean) => ({ __kaminTook: n, has, __view: 'claudeBridgeChat', document: 1 })

it('puts the text at the caret of the field, as typed, and says so', () => {
  const typed = vi.fn()
  field().addEventListener('input', typed)
  field().setSelectionRange(0, 0)
  page.__kaminPut(5, 'a', 'one\ntwo ')
  expect(field().value).toBe('one\ntwo older')
  expect(field().selectionStart).toBe('one\ntwo '.length)
  expect(document.activeElement).toBe(field())
  expect(typed).toHaveBeenCalledOnce()
  expect(said).toEqual([answer(5, true)])
})

it('takes a part once, however often it is told', () => {
  for (let i = 0; i < 3; i++) page.__kaminPut(5, 'a', 'x')
  expect(field().value.match(/x/g)).toHaveLength(1)
  expect(said).toEqual([answer(5, true), answer(5, true), answer(5, true)])
})

it('takes nothing for another chat, and waits while it does not know its own', () => {
  page.__kaminPut(5, 'b', 'x')
  expect(said).toEqual([answer(5, false)])
  tabs.value = [{ id: 'tab' }] as never
  page.__kaminPut(6, 'a', 'x')
  expect(said).toHaveLength(1)
  tabs.value = [{ id: 'tab', nativeSessionId: 'a' }] as never
  page.__kaminPut(6, 'a', 'x')
  expect(said[1]).toEqual(answer(6, true))
})

it('types into the console when the person writes there, but no Enter', () => {
  console_()
  page.__kaminPut(5, 'a', 'ls')
  expect(input).toHaveBeenCalledExactlyOnceWith('ls')
  expect(choseField('tab')).toBe(false)
  page.__kaminPut(6, 'a', 'one\ntwo')
  expect(input).toHaveBeenCalledOnce()
  expect(field().value).toBe('older')
  expect(said).toEqual([answer(5, true), answer(6, false)])
})

it('waits for a dialog to close, and leaves a search field alone', () => {
  document.body.insertAdjacentHTML('beforeend', '<div aria-modal="true"></div>')
  page.__kaminPut(5, 'a', 'x')
  expect(said).toEqual([])
  document.querySelector('[aria-modal]')!.outerHTML = '<input id="search">'
  document.querySelector<HTMLInputElement>('#search')!.focus()
  page.__kaminPut(5, 'a', 'x')
  expect(said).toEqual([answer(5, false)])
  expect(field().value).toBe('older')
})
