// @vitest-environment jsdom
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { useLogTail } from './useLogTail'

let root: HTMLElement
beforeEach(() => { root = document.createElement('div') })
afterEach(() => { act(() => render(null, root)) })

function Log({ lines }: { lines: string[] }) {
  return <div class="log" {...useLogTail(lines)}>{lines}</div>
}

/** Draws `lines`; the log is 1000px tall in a window of 100px. */
function draw(lines: string[]): HTMLElement {
  act(() => { render(<Log lines={lines} />, root) })
  const log = root.querySelector<HTMLElement>('.log')!
  Object.defineProperties(log, { scrollHeight: { value: 1000, configurable: true }, clientHeight: { value: 100, configurable: true } })
  return log
}

function scrollTo(log: HTMLElement, top: number): void {
  log.scrollTop = top
  act(() => { log.dispatchEvent(new Event('scroll')) })
}

it('follows the last line', () => {
  const log = draw(['a'])
  draw(['a', 'b'])
  expect(log.scrollTop).toBe(1000)
})

it('stays where the user reads, and follows again from the end', () => {
  const log = draw(['a'])
  scrollTo(log, 300)
  draw(['a', 'b'])
  expect(log.scrollTop).toBe(300)
  scrollTo(log, 880)
  draw(['a', 'b', 'c'])
  expect(log.scrollTop).toBe(1000)
})
