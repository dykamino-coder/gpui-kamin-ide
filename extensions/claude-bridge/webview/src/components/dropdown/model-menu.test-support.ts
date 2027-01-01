// The model selector called as a plain function: its state outlives a call, its
// effects run during it, and the bridge records what a pick sends. Import this
// before the selector's own modules.
import { beforeEach, vi } from 'vitest'
import type { ComponentProps, VNode } from 'preact'

const f = vi.hoisted(() => ({
  state: [] as unknown[],
  cursor: 0,
  bridge: {
    changeModel: vi.fn(),
    requestEngineModels: vi.fn(),
    requestCodexModels: vi.fn(),
    setDefaultEngine: vi.fn(),
    newAgentSession: vi.fn(),
    getConfig: vi.fn(),
    openExternal: vi.fn(),
  },
}))
export { f }
vi.mock('preact/hooks', () => ({
  useState: (initial: unknown) => {
    const i = f.cursor++
    if (!(i in f.state)) f.state[i] = initial
    return [f.state[i], (value: unknown) => { f.state[i] = value }]
  },
  useEffect: (effect: () => void) => { effect() },
  useLayoutEffect: () => {},
  useRef: () => ({ current: null }),
}))
vi.mock('../../hooks/useBridge', () => ({ useBridge: () => f.bridge }))

import { DropdownOption } from './DropdownOption'
import { ModelDropdown } from './ModelDropdown'

export function render(): VNode<any> {
  f.cursor = 0
  return ModelDropdown() as VNode<any>
}

export function walk(node: unknown, visit: (v: VNode<any>) => void): void {
  if (Array.isArray(node)) return node.forEach(n => walk(n, visit))
  if (!node || typeof node !== 'object') return
  const v = node as VNode<any>
  visit(v)
  walk(v.props?.children, visit)
}

export type Option = ComponentProps<typeof DropdownOption> & { icon: VNode<any> }

export function options(node: unknown): Option[] {
  const found: Option[] = []
  walk(node, v => { if (v.type === DropdownOption) found.push(v.props) })
  return found
}

beforeEach(() => { f.state = [] })
