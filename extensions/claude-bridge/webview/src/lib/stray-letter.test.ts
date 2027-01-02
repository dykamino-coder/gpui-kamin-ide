// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it } from 'vitest'
import { listenForChatReturn } from './chat-focus'

let stop: () => void
beforeEach(() => {
  document.body.innerHTML = '<button id="row">another chat</button><div data-chat-column>' +
    '<button id="steps">steps</button><p>answer</p><pre id="code" tabindex="0">code</pre>' +
    '<input id="answer"><select id="choice"></select>' +
    '<div class="input-bar"><textarea id="prompt-input"></textarea></div></div>'
  stop = listenForChatReturn()
})
afterEach(() => {
  stop()
  document.body.replaceChildren()
})

const at = (id: string) => document.getElementById(id)!
/** Where the letter goes after the key. */
function press(from: HTMLElement, key: string, how: KeyboardEventInit = {}): string {
  if (from === document.body) (document.activeElement as HTMLElement).blur()
  else from.focus()
  from.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...how }))
  return document.activeElement!.id
}

it.each(['a', '\u044f', '7', '/', 'Unidentified'])('%s typed after a press on the chat is for its field', key => {
  expect(press(document.body, key)).toBe('prompt-input')
  expect(press(at('steps'), key)).toBe('prompt-input')
  expect(press(at('code'), key)).toBe('prompt-input')
})

it.each([' ', 'Enter', 'Tab', 'F2', 'Escape', 'Backspace', 'ArrowUp', 'PageUp', 'PageDown', 'Home', 'End', 'Shift'])(
  '"%s" stays where it is', key => {
    expect(press(document.body, key)).toBe('')
    expect(press(at('steps'), key)).toBe('steps')
  })

it('a shortcut, a field and a button outside of the chat keep their letters', () => {
  for (const how of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }]) expect(press(document.body, 'c', how)).toBe('')
  for (const id of ['answer', 'choice', 'row']) expect(press(at(id), 'a')).toBe(id)
})

it.each(['<div role="menu"></div>', '<div role="dialog"></div>', '<div aria-modal="true"></div>'])(
  'what is open over the chat keeps them: %s', open => {
    at('answer').insertAdjacentHTML('beforebegin', open)
    expect(press(document.body, 'a')).toBe('')
    expect(press(at('steps'), 'a')).toBe('steps')
  })

it('whoever listens to letters itself has them', () => {
  at('steps').addEventListener('keydown', event => event.preventDefault())
  expect(press(at('steps'), 'a')).toBe('steps')
})

it('a page that is only a console gives them to the console', () => {
  document.body.innerHTML = '<div data-chat-console=""><textarea id="line"></textarea></div>'
  expect(press(document.body, 'a')).toBe('line')
})

it('a chat behind the settings gets nothing', () => {
  document.querySelector('[data-chat-column]')!.setAttribute('hidden', '')
  expect(press(document.body, 'a')).toBe('')
})
