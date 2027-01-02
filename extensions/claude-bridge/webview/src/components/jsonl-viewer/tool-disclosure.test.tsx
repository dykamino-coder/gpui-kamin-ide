// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { turnStepsOpen } from '../../signals/turn-steps'
import { JsonlToolUse } from './JsonlToolUse'
import { JsonlToolResult } from './JsonlToolResult'
import { StepExpansion } from './step-expansion'

const root = document.createElement('div')
afterEach(() => {
  document.getSelection()?.removeAllRanges()
  act(() => render(null, root))
  root.remove()
  turnStepsOpen.value = new Map()
})

function click(selector: string) {
  act(() => root.querySelector<HTMLElement>(selector)!.click())
}

it('mounts only the requested input and releases it on close', () => {
  const encode = vi.fn((id: number) => ({ id, content: 'x'.repeat(16384) }))
  const calls = Array.from({ length: 50 }, (_, id) =>
    <JsonlToolUse key={id} toolUseId={String(id)} toolName="Demo" input={{ data: { toJSON: () => encode(id) } }} />)
  act(() => render(<>{calls}</>, root))
  expect(encode).not.toHaveBeenCalled()
  expect(root.querySelector('.tool-body')).toBeNull()
  click('[data-tool-use-id="7"] .tool-header')
  expect(encode.mock.calls).toEqual([[7]])
  expect(root.querySelectorAll('.tool-body')).toHaveLength(1)
  expect(root.querySelector('.tool-body')?.textContent).toContain('"id":7')
  click('[data-tool-use-id="7"] .tool-header')
  expect(root.querySelector('.tool-body')).toBeNull()
  expect(encode).toHaveBeenCalledTimes(1)
})

it('defers even the result summary until the call opens, also when the result arrives late', () => {
  const read = vi.fn(() => 'payload')
  const result = { isError: true, content: [{ type: 'text' as const, get text() { return read() } }] }
  const call = { toolName: 'Read', toolUseId: 'read', input: { file_path: '/file' } }
  act(() => render(<JsonlToolUse {...call} />, root))
  act(() => render(<JsonlToolUse {...call} result={result} />, root))
  expect(root.textContent).toContain('/file')
  expect(root.textContent).toContain('failed')
  expect(read).not.toHaveBeenCalled()
  click('.tool-header')
  expect(root.textContent).toContain('7 chars')
  expect(root.textContent).not.toContain('payload')
  click('.result-header')
  expect(root.textContent).toContain('payload')
  click('.tool-header')
  expect(root.querySelector('.tool-result-inline')).toBeNull()
  click('.tool-header')
  expect(root.textContent).toContain('payload')
})

it.each(['Edit', 'MultiEdit', 'Write', 'TodoWrite', 'SendMessage', 'mcp__server__Edit'])(
  'keeps %s initially open and respects a manual close', toolName => {
    const call = { toolName, toolUseId: 'a', input: { content: 'message', todos: [] } }
    act(() => render(<JsonlToolUse {...call} />, root))
    expect(root.querySelector('.tool-body')).not.toBeNull()
    click('.tool-header')
    act(() => render(<JsonlToolUse {...call} result={{ content: 'ok', isError: false }} />, root))
    expect(root.querySelector('.tool-body')).toBeNull()
  },
)

it('keeps scoped choices across eviction, including a result received while closed', () => {
  function show(ready: boolean) {
    act(() => render(<StepExpansion.Provider value="row">
      <JsonlToolUse toolUseId="one" toolName="Agent" input={{ prompt: 'instructions' }}
        result={ready ? { content: 'answer', isError: false } : undefined} />
    </StepExpansion.Provider>, root))
  }
  show(false)
  expect(root.textContent).not.toContain('instructions')
  click('.prompt-header')
  click('.tool-header')
  act(() => render(null, root))
  show(true)
  expect(root.querySelector('.tool-body')).toBeNull()
  click('.tool-header')
  expect(root.textContent).toContain('instructions')
  expect(root.textContent).toContain('answer')
  click('.result-header')
  act(() => render(null, root))
  show(true)
  expect(root.textContent).toContain('instructions')
  expect(root.textContent).not.toContain('answer')
})

it('uses native activation once, retaining focus and identifying the mounted body for all four headers', () => {
  document.body.append(root)
  act(() => render(<>
    <JsonlToolUse toolUseId="agent" toolName="Agent" input={{ prompt: 'instructions' }}
      result={{ isError: true, content: 'error' }} />
    <JsonlToolResult content="standalone" />
  </>, root))
  for (const selector of ['.tool-header', '.prompt-header', '.tool-result-inline .result-header', '.block-tool-result .result-header']) {
    const button = root.querySelector<HTMLButtonElement>(selector + ' button')!
    expect(button).toBeInstanceOf(HTMLButtonElement)
    expect(button.type).toBe('button')
    expect(button.tabIndex).toBe(0)
    expect(document.getElementById(button.getAttribute('aria-labelledby')!)?.textContent).toBeTruthy()
    button.focus()
    for (const [key, code] of [['Enter', 'Enter'], [' ', 'Space']]) {
      expect(button.getAttribute('aria-expanded')).toBe('false')
      // jsdom не синтезирует click кнопки при нажатии клавиши.
      act(() => {
        for (const type of ['keydown', 'keyup']) {
          const event = new KeyboardEvent(type, { key, code, bubbles: true, cancelable: true })
          expect(button.dispatchEvent(event)).toBe(true)
          if (type === (key === ' ' ? 'keyup' : 'keydown')) button.click()
        }
      })
      expect(document.activeElement).toBe(button)
      expect(button.getAttribute('aria-expanded')).toBe('true')
      expect(document.getElementById(button.getAttribute('aria-controls')!)).not.toBeNull()
      if (key === 'Enter') act(() => button.click())
    }
  }
})

it('keeps the full Write preview while its parent is closed', () => {
  const content = 'line\n'.repeat(41) + 'last'
  act(() => render(<JsonlToolUse toolName="Write" toolUseId="w" input={{ content }} />, root))
  expect(root.textContent).not.toContain('last')
  click('.tool-body button')
  click('.tool-header')
  expect(root.textContent).not.toContain('last')
  click('.tool-header')
  expect(root.textContent).toContain('last')
})

it('keeps the long command output open after closing and reopening a call', () => {
  const result = { isError: false, content: 'line\n'.repeat(32) }
  act(() => render(<JsonlToolUse toolName="Bash" toolUseId="b" input={{ command: 'demo' }} result={result} />, root))
  click('.tool-header')
  click('.result-header')
  click('.tool-result-inline button[aria-expanded="false"]')
  click('.tool-header')
  expect(root.querySelector('.tool-result-inline')).toBeNull()
  click('.tool-header')
  expect(root.textContent).toContain('Collapse')
})

it('keeps a standalone result independent and restores its choice by id', () => {
  function show() {
    act(() => render(<StepExpansion.Provider value="row">
      <JsonlToolResult toolUseId="a" content="first" />
      <JsonlToolResult toolUseId="b" content="second" />
    </StepExpansion.Provider>, root))
  }
  show()
  expect(root.querySelector('.result-body')).toBeNull()
  click('.result-header')
  act(() => render(null, root))
  show()
  expect(root.textContent).toContain('first')
  expect(root.textContent).not.toContain('second')
})

it('leaves text selection and links in a summary alone', () => {
  document.body.append(root)
  act(() => render(<JsonlToolUse toolName="Read" toolUseId="a" input={{ file_path: '/file' }} />, root))
  const summary = root.querySelector('.tool-summary')!
  const selection = document.getSelection()!
  selection.selectAllChildren(summary)
  click('.tool-summary')
  expect(root.querySelector('.tool-body')).toBeNull()
  selection.removeAllRanges()
  const link = document.createElement('a')
  link.href = '#file'
  link.innerHTML = '<span>file</span>'
  summary.append(link)
  expect(link.closest('button')).toBeNull()
  const follow = vi.fn((event: MouseEvent) => event.preventDefault())
  link.addEventListener('click', follow)
  click('.tool-summary a span')
  expect(follow).toHaveBeenCalledOnce()
  expect(root.querySelector('.tool-body')).toBeNull()
  click('.tool-summary')
  expect(root.querySelector('.tool-body')).not.toBeNull()
})
