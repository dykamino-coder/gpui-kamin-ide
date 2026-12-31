// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { activeTabId, tabs } from '../signals/tabs'
import { listenForChatReturn } from './chat-focus'

const shim = new Function('V', 'd', 'fetch', 'requestIdleCallback', readFileSync('../../../crates/shell/src/host/webview_takes.js', 'utf8'))
const page = window as unknown as Window & { __kaminTakes(n: number): void; __kaminHas?(n: number): void; __kaminWriterSwitch?: number }
const replies: [string, boolean][] = []
const ask = () => page.__kaminTakes(17)
const resume = () => window.dispatchEvent(new CustomEvent('kamin-resume-chat', { detail: 'native' }))
const field = () => document.querySelector<HTMLTextAreaElement>('#prompt-input')!
const line = () => document.querySelector<HTMLTextAreaElement>('#console')!
const name = () => document.querySelector('button')!
const shown = () => {
  document.body.innerHTML = '<button class="session-title">Title</button>' +
    '<div class="input-bar"><textarea id="prompt-input">draft</textarea></div>' +
    '<div data-chat-console="zen"><textarea id="console" class="xterm-helper-textarea"></textarea></div>'
}
let stop: () => void
beforeEach(() => {
  tabs.value = [{ id: 'tab', nativeSessionId: 'native' }, { id: 'native', nativeSessionId: 'other' }] as never
  activeTabId.value = 'tab'
  stop = listenForChatReturn()
  shown()
  shim('claudeBridgeChat.native', 1, async (_: string, opts: { body: string }) => {
    replies.push([document.activeElement!.id, JSON.parse(opts.body).line])
  }, (idle: () => void) => idle())
})
afterEach(() => {
  stop()
  replies.length = 0
  document.body.replaceChildren()
  localStorage.clear()
  delete page.__kaminWriterSwitch
  activeTabId.value = null
  tabs.value = []
})

for (const first of ['held', 'return']) {
  for (const view of ['chat', 'console', 'both']) {
    it(first + ' first, ' + view + ' with a draft', () => {
      const target = view === 'chat' ? field() : line()
      if (view === 'chat') line().remove()
      if (view === 'console') field().parentElement!.setAttribute('inert', '')
      name().focus()
      for (const run of first === 'held' ? [ask, resume] : [resume, ask]) {
        run()
        expect(document.activeElement).toBe(target)
      }
      expect(replies).toEqual([[target.id, true]])
    })
  }
}

it('ignores a switch even when the other tab id equals the old session id', () => {
  name().focus()
  activeTabId.value = 'native'
  resume()
  expect(document.activeElement).toBe(name())
  activeTabId.value = 'tab'
  resume()
  expect(document.activeElement).toBe(line())
})

it('remembers actual input through page disposal, until a click or a newer switch', () => {
  field().focus()
  field().dispatchEvent(new KeyboardEvent('keydown', { key: 'Unidentified', bubbles: true }))
  field().value += 'x'
  field().dispatchEvent(new InputEvent('input', { data: 'x', bubbles: true }))
  stop()
  shown()
  stop = listenForChatReturn()
  ask()
  expect(document.activeElement).toBe(field())
  line().parentElement!.dispatchEvent(new Event('pointerdown', { bubbles: true }))
  name().focus()
  resume()
  expect(document.activeElement).toBe(line())
  field().dispatchEvent(new Event('pointerdown', { bubbles: true }))
  name().focus()
  resume()
  expect(document.activeElement).toBe(field())
  page.__kaminWriterSwitch = 1
  name().focus()
  resume()
  expect(document.activeElement).toBe(line())
})

it('keeps held letters until a writer is present and the modal has closed', () => {
  field().disabled = true
  line().parentElement!.removeAttribute('data-chat-console')
  ask()
  expect(replies).toEqual([])
  field().disabled = false
  name().setAttribute('aria-modal', 'true')
  resume()
  ask()
  expect(replies).toEqual([])
  expect(document.activeElement).toBe(document.body)
  name().removeAttribute('aria-modal')
  ask()
  expect(replies).toEqual([['prompt-input', true]])
})

it('keeps held letters for the console that is still to come, unless it cannot or a press chose the field', () => {
  const page = window as Window & { __kaminConsoleMode?: boolean }
  const consoleLine = line().parentElement!
  field().focus()
  try {
    page.__kaminConsoleMode = true
    consoleLine.remove()
    ask()
    expect(replies).toEqual([])
    document.body.append(consoleLine)
    ask()
    expect(replies.splice(0)).toEqual([['console', true]])
    consoleLine.remove()
    field().focus()
    document.body.firstElementChild!.setAttribute('data-no-console', '')
    ask()
    expect(replies.splice(0)).toEqual([['prompt-input', true]])
    document.body.firstElementChild!.removeAttribute('data-no-console')
    field().dispatchEvent(new Event('pointerdown', { bubbles: true }))
    replies.length = 0
    ask()
    expect(replies.splice(0)).toEqual([['prompt-input', true]])
    // Back in Chat the field stands behind the console for one more moment.
    page.__kaminConsoleMode = false
    localStorage.clear()
    field().parentElement!.setAttribute('inert', '')
    document.body.append(consoleLine)
    ask()
    expect(replies).toEqual([])
    consoleLine.remove()
    field().parentElement!.removeAttribute('inert')
    ask()
    expect(replies).toEqual([['prompt-input', true]])
  } finally { delete page.__kaminConsoleMode }
})

it('does not promise the keyboard to an unrelated active editor', () => {
  const search = document.createElement('input')
  document.body.append(search)
  search.id = 'search'
  search.focus()
  ask()
  expect(document.activeElement).toBe(search)
  expect(replies).toEqual([['search', false]])
})

it('does not turn the initial caret into a choice when both lines appear', () => {
  field().focus()
  field().dispatchEvent(Object.assign(new Event('input', { bubbles: true }), { draftRestore: true }))
  ask()
  expect(replies).toEqual([['console', true]])
  page.__kaminWriterSwitch = -2
  ask()
  expect(document.activeElement).toBe(field())
  page.__kaminWriterSwitch = 3
  ask()
  expect(document.activeElement).toBe(line())
})

it('says nothing if the writer cannot take the caret', () => {
  name().focus()
  line().focus = () => {}
  ask()
  expect(replies).toEqual([])
})

it('does not acknowledge delivery of a batch just because the page was idle', () => {
  ask()
  page.__kaminHas?.(18)
  expect(replies).toEqual([['console', true]])
})
