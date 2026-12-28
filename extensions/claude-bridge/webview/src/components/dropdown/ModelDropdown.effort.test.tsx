// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { KNOWN_ENGINES, type CodexModelInfo, type TabInfo } from '@kamin/bridge-contracts/types'

const bridge = vi.hoisted(() => ({
  changeModel: vi.fn(),
  changeEffort: vi.fn(),
  requestEngineModels: vi.fn(),
  requestCodexModels: vi.fn(),
  setDefaultEngine: vi.fn(),
  newAgentSession: vi.fn(),
  getConfig: vi.fn(),
  openExternal: vi.fn(),
}))

vi.mock('../../hooks/useBridge', () => ({ useBridge: () => bridge }))

import { ModelDropdown } from './ModelDropdown'
import { pickedEffortByTab } from '../../signals/ui'
import { activeTabId, tabs } from '../../signals/tabs'
import { pickSettled } from '../../signals/waiting-pick'
import { currentEffort, currentModel } from '../../signals/ui'
import { engineCatalogs, engines, receiveEngineModels } from '../../signals/agent'

const root = document.createElement('div')
const settle = async () => {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, 10))
  })
}

const agyModel: CodexModelInfo = {
  id: 'gemini-4-neon',
  model: 'gemini-4-neon-medium',
  displayName: 'Gemini 4 Neon',
  description: 'Antigravity flagship',
  isDefault: true,
  defaultReasoningEffort: 'medium',
  reasoningEfforts: ['low', 'medium', 'high'],
  efforts: { low: 'gemini-4-neon-low', medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high' },
}

const codexAutoModel: CodexModelInfo = {
  id: 'gpt-5.5',
  model: 'gpt-5.5',
  displayName: 'GPT-5.5',
  description: 'Frontier',
  isDefault: true,
  defaultReasoningEffort: null,
  reasoningEfforts: ['low', 'medium', 'high'],
}

function mount(tab: Partial<TabInfo>): void {
  pickSettled('t1')
  tabs.value = [{ id: 't1', status: 'connected', ...tab } as TabInfo]
  activeTabId.value = 't1'
  act(() => render(<ModelDropdown />, root))
}

async function openMenu(): Promise<void> {
  await act(() => {
    root.querySelector<HTMLButtonElement>('.perm-trigger')!.click()
  })
  await settle()
}

function effortPanel(): HTMLElement {
  const row = root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!
  return row.nextElementSibling as HTMLElement
}

function effortItem(name: string): HTMLElement | undefined {
  return [...effortPanel().querySelectorAll<HTMLElement>('[data-menu-item]')].find((el) =>
    el.querySelector('.perm-option-name')?.textContent?.startsWith(name),
  )
}

beforeEach(() => {
  vi.clearAllMocks()
  document.body.append(root)
  engines.value = KNOWN_ENGINES
  engineCatalogs.value = {}
  pickedEffortByTab.value = new Map()
  currentEffort.value = 'high'
  currentModel.value = 'claude-opus-5-6'
  receiveEngineModels({ engine: 'codex', models: [codexAutoModel] })
  receiveEngineModels({ engine: 'antigravity', models: [agyModel] })
})

afterEach(() => {
  act(() => render(null, root))
  root.remove()
})

describe('ModelDropdown unified effort level', () => {
  it('shows model + real effort on the trigger for Claude, ChatGPT (Auto/reported), and Antigravity (variant)', () => {
    mount({ engine: 'claude', model: 'claude-opus-5-6' })
    expect(root.querySelector('.perm-trigger > span')?.textContent).toBe('Opus 5.6')
    expect(root.querySelector('.perm-trigger-secondary')?.textContent).toBe('Medium')

    mount({ engine: 'codex', model: 'gpt-5.5', effort: undefined })
    expect(root.querySelector('.perm-trigger > span')?.textContent).toBe('GPT-5.5')
    expect(root.querySelector('.perm-trigger-secondary')?.textContent).toBe('Auto')

    mount({ engine: 'codex', model: 'gpt-5.5', effort: 'medium' })
    expect(root.querySelector('.perm-trigger-secondary')?.textContent).toBe('Medium')

    mount({ engine: 'antigravity', model: 'gemini-4-neon-high', effort: undefined })
    expect(root.querySelector('.perm-trigger > span')?.textContent).toBe('Gemini 4 Neon')
    expect(root.querySelector('.perm-trigger-secondary')?.textContent).toBe('High')
  })

  it('selects effort via mouse in Claude (Recommended badge + Max limit note) and Antigravity variant', async () => {
    mount({ engine: 'claude', model: 'claude-opus-5-6' })
    await openMenu()

    const row = root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!
    expect(row.textContent).toContain('Effort level')
    expect(row.textContent).toContain('Medium')
    await act(() => row.click())

    expect(effortPanel().hidden).toBe(false)
    expect(effortPanel().textContent).toContain('Higher effort gives more thorough answers')
    expect(effortItem('Medium')?.querySelector('.perm-option-badge')?.textContent).toBe('Recommended')
    expect(effortItem('High')?.querySelector('.perm-option-badge')).toBeNull()
    expect(effortItem('Max')?.textContent).toContain('uses significantly more of your limit')

    await act(() => effortItem('High')!.click())
    expect(bridge.changeEffort).toHaveBeenCalledWith('t1', 'high')
    expect(pickedEffortByTab.value.get('t1')).toBe('high')

    // Antigravity: choosing High in an open chat delegates to bridge.changeEffort
    // (server switches the variant) without mutating the default new-chat currentModel.
    currentModel.value = 'claude-opus-5-6'
    mount({ engine: 'antigravity', model: 'gemini-4-neon-low', effort: undefined })
    await openMenu()
    await act(() => root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!.click())
    expect(effortItem('Low')?.getAttribute('aria-checked')).toBe('true')
    await act(() => effortItem('High')!.click())
    expect(bridge.changeEffort).toHaveBeenLastCalledWith('t1', 'high')
    expect(currentModel.value).toBe('claude-opus-5-6')
  })

  it('shows Auto as a checked submenu option when the engine picks its own level', async () => {
    mount({ engine: 'codex', model: 'gpt-5.5', effort: undefined })
    await openMenu()
    await act(() => root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!.click())
    expect(effortItem('Auto')?.getAttribute('aria-checked')).toBe('true')
    await act(() => effortItem('Auto')!.click())
    expect(bridge.changeEffort).not.toHaveBeenCalled()
  })

  it('navigates Effort level submenu via keyboard and closes submenu then menu on Escape', async () => {
    const pressEscape = async (type: 'keydown' | 'keyup', repeat = false) => {
      await act(() => {
        ;(document.activeElement ?? document).dispatchEvent(
          new KeyboardEvent(type, { key: 'Escape', repeat, bubbles: true }),
        )
      })
      await settle()
    }
    mount({ engine: 'claude', model: 'claude-opus-5-6' })
    await openMenu()

    const effortRow = root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!
    effortRow.focus()
    await act(() => {
      effortRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    })
    await settle()
    expect(effortRow.getAttribute('aria-expanded')).toBe('true')
    expect(effortPanel().contains(document.activeElement)).toBe(true)

    // First Escape closes submenu and returns focus to Effort level row.
    await pressEscape('keydown')
    expect(effortRow.getAttribute('aria-expanded')).toBe('false')
    expect(document.activeElement).toBe(effortRow)
    await pressEscape('keyup')

    // Re-enter with Enter and pick first option (Low) with Enter.
    await act(() => {
      effortRow.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    await settle()
    await act(() => {
      document.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    })
    expect(bridge.changeEffort).toHaveBeenCalledWith('t1', 'low')

    // Open again, open submenu, Escape twice closes whole menu.
    await openMenu()
    const row2 = root.querySelector<HTMLElement>('[data-menu-row="effort-level"]')!
    await act(() => row2.click())
    await settle()
    await pressEscape('keydown')
    expect(row2.getAttribute('aria-expanded')).toBe('false')
    await pressEscape('keyup')
    await pressEscape('keydown')
    await pressEscape('keyup')
    expect(root.querySelector('.perm-menu.visible')).toBeNull()
  })
})
