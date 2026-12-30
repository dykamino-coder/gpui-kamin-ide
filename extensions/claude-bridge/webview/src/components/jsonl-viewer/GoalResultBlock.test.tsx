// @vitest-environment jsdom
// Goal state remains legible without colour or a pointer.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it } from 'vitest'
import { GoalResultBlock, parseGoalResult } from './GoalResultBlock'
import styles from './GoalResultBlock.module.css'

const root = document.createElement('div')
afterEach(() => render(null, root))

it.each([true, false])('shows the state and preserves the details action (reached = %s)', ok => {
  const result = parseGoalResult(JSON.stringify({ ok, reason: 'First line\nFurther details' }))!
  act(() => render(<GoalResultBlock result={result} />, root))
  expect(root.querySelector('.' + styles.label)?.textContent).toBe(ok ? 'Goal reached' : 'Goal in progress')
  expect(root.firstElementChild?.classList.contains(styles.reached!)).toBe(ok)
  expect(root.textContent).toContain('First line')
  expect(root.textContent).not.toContain('Further details')
  const details = root.querySelector('button')!
  act(() => details.click())
  expect(details.getAttribute('aria-expanded')).toBe('true')
  expect(root.textContent).toContain('Further details')
  act(() => details.click())
  expect(details.getAttribute('aria-expanded')).toBe('false')
  expect(root.textContent).not.toContain('Further details')
})

it('shows no action on a single-line reason', () => {
  act(() => render(<GoalResultBlock result={{ ok: true, reason: 'Done' }} />, root))
  expect(root.querySelector('button')).toBeNull()
})
