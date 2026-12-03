// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { KNOWN_ENGINES } from '../../shared/types'
import { engines } from '../signals/agent'
import { useSlashAutocomplete } from './useSlashAutocomplete'

const state = vi.hoisted(() => ({
  tabs: { value: [] as { id: string; engine: string }[] },
  active: { value: '' },
  skills: { value: [] as { name: string; description: string }[] },
}))
vi.mock('../signals/tabs', () => ({
  tabs: state.tabs,
  activeTabId: state.active,
}))
vi.mock('../signals/ui', () => ({ installedSkills: state.skills }))

let hook: ReturnType<typeof useSlashAutocomplete>
const root = document.createElement('div')
function Probe() {
  hook = useSlashAutocomplete()
  return null
}

afterEach(() => {
  act(() => render(null, root))
  engines.value = KNOWN_ENGINES
})

it.each(KNOWN_ENGINES)('completes every command in the $id descriptor, including on legacy servers', (engine) => {
  state.tabs.value = [{ id: 'chat', engine: engine.id }]
  state.active.value = 'chat'
  state.skills.value = []
  engines.value = KNOWN_ENGINES.map((info) => ({
    ...info,
    slashCommands: undefined,
  }))
  act(() => render(<Probe />, root))
  act(() => hook[1].onInput('/'))
  expect(hook[0].matches).toEqual(engine.slashCommands)
  for (const command of engine.slashCommands) {
    act(() => hook[1].onInput(command.name.slice(0, -1)))
    expect(hook[0].matches).toContainEqual(command)
  }
})

it.each([[undefined], [[]], [[{ name: '/native', description: 'Native command' }]]])(
  'uses the registry catalog, including an explicitly empty one (%j)',
  (catalog) => {
    state.tabs.value = [{ id: 'chat', engine: 'antigravity' }]
    state.active.value = 'chat'
    state.skills.value = [{ name: '/skill', description: 'Installed skill' }]
    engines.value = KNOWN_ENGINES.map((info) => ({
      ...info,
      slashCommands: catalog,
    }))
    act(() => render(<Probe />, root))
    act(() => hook[1].onInput('/'))
    const names = hook[0].matches.map((command) => command.name)
    expect(names).toContain('/skill')
    expect(names).not.toContain('/login')
    expect(names.includes('/thinking')).toBe(catalog === undefined)
    expect(names.includes('/native')).toBe(!!catalog?.length)
  },
)

it('switches catalogs with the active tab while reusing the same skills snapshot', () => {
  state.tabs.value = [
    { id: 'one', engine: 'claude' },
    { id: 'two', engine: 'antigravity' },
  ]
  state.active.value = 'one'
  state.skills.value = [{ name: '/native', description: 'Skill with the same name' }]
  engines.value = KNOWN_ENGINES.map((info) => ({
    ...info,
    slashCommands: info.id === 'antigravity' ? [{ name: '/native', description: 'Native command' }] : undefined,
  }))
  act(() => render(<Probe />, root))
  act(() => hook[1].onInput('/'))
  expect(hook[0].matches.find((command) => command.name === '/native')?.description).toBe('Skill with the same name')
  act(() => {
    state.active.value = 'two'
    hook[1].onInput('/')
  })
  expect(hook[0].matches).toEqual([{ name: '/native', description: 'Native command' }])
  act(() => {
    state.active.value = 'one'
    hook[1].onInput('/btw')
  })
  expect(hook[0].matches.map((command) => command.name)).toEqual(['/btw'])
})
