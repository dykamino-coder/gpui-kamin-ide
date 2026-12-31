import { Button } from '../ui/Button'
import { expect, it, vi } from 'vitest'
import { InputControls } from './InputControls'
import { SendButton, sendHint } from './SendButton'

type Node = { type?: unknown; props?: { children?: unknown; [key: string]: unknown } }
const kids = (node: Node): Node[] => ([] as unknown[]).concat(node.props?.children ?? []).filter(Boolean) as Node[]
const steerButton = (root: Node): Node | undefined =>
  kids(root).flatMap(child => child.type === 'span' ? kids(child) : []).find(child => child.type === Button)

it('offers the clarification inside the permanent controls row, never as an extra row', () => {
  const idle = InputControls({}) as Node
  const run = vi.fn()
  const busy = InputControls({ steer: { ready: true, run } }) as Node
  // The same direct children in both states: nothing is added below the input.
  expect(kids(busy).map(child => child.type)).toEqual(kids(idle).map(child => child.type))
  expect(steerButton(idle)).toBeUndefined()
  const button = steerButton(busy)!
  expect(button.props?.['aria-keyshortcuts']).toBe('Alt+M')
  expect(button.props?.disabled).toBe(false)
  ;(button.props?.onClick as () => void)()
  expect(run).toHaveBeenCalledOnce()
})

it('keeps the action visible but inactive until there is a draft to clarify with', () => {
  const button = steerButton(InputControls({ steer: { ready: false, run: vi.fn() } }) as Node)!
  expect(button.props?.disabled).toBe(true)
})

it('says on the send button that Enter queues while a turn runs', () => {
  expect(sendHint(false, true)).toBeUndefined()
  expect(sendHint(true, false)).toBe('Queue for the next turn (Enter)')
  expect(sendHint(true, true)).toContain('Alt+M')
  const props = { queueCount: 0, onClick: vi.fn() }
  expect((SendButton({ ...props, mode: 'send', hint: sendHint(true, true) }) as Node).props?.['data-tooltip']).toContain('Queue for the next turn')
  expect((SendButton({ ...props, mode: 'stop', hint: sendHint(true, true) }) as Node).props?.['data-tooltip']).toBe('Stop (interrupt)')
})
