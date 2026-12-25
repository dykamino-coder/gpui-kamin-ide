import { afterEach, expect, it } from 'vitest'
import { KNOWN_ENGINES, type AgentEngineInfo } from '@kamin/bridge-contracts/types'
import { engines } from '../../signals/agent'
import { EngineIcon } from './EngineIcon'

afterEach(() => { engines.value = KNOWN_ENGINES })

it.each(KNOWN_ENGINES)('renders the shared $name brand at the surrounding text size', info => {
  const icon = EngineIcon({ engine: info.id })
  expect(icon.type).toBe('svg')
  expect(icon.props).toMatchObject({ viewBox: '0 0 24 24', 'aria-label': info.name,
    style: { color: info.brandIcon!.color, width: '1em', height: '1em', flexShrink: 0 } })
  expect(icon.props.children.map((path: any) => path.props.d)).toEqual(info.brandIcon!.paths)
})

it.each(KNOWN_ENGINES)('keeps the $name brand with a legacy server registry', ({ brandIcon: _, ...legacy }) => {
  engines.value = [legacy]
  expect(EngineIcon({ engine: legacy.id }).props.style.color).toBe(KNOWN_ENGINES.find(e => e.id === legacy.id)!.brandIcon!.color)
  expect(EngineIcon({ info: legacy }).type).toBe('svg')
})

it('uses a server-provided brand for any engine and preserves the old glyph without one', () => {
  const future = { ...KNOWN_ENGINES[0], id: 'future', name: 'Future', icon: 'fa-star', brandIcon: undefined } as unknown as AgentEngineInfo
  expect(EngineIcon({ info: future }).props.class).toBe('engine-icon fas fa-star')
  const icon = EngineIcon({ info: { ...future, brandIcon: { paths: ['M0 0h24v24z'], color: '#123456' } }, size: 12, muted: true })
  expect(icon.type).toBe('svg')
  expect(icon.props.style).toMatchObject({ color: '#123456', fontSize: '12px', opacity: 0.45 })
})
