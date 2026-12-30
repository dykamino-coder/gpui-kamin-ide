// The divider where a chat moved to the other agent (server writes a system
// `engine_switch` entry into the conversation's transcript). The vnode tree is
// inspected directly (the suite has no DOM environment).
import { afterEach, expect, it } from 'vitest'
import type { JsonlEntryData } from '../../types/jsonl'
import { engineCatalogs, receiveEngineModels } from '../../signals/agent'
import { SystemEntry } from './SystemEntry'
import { systemEntryDraws } from '@kamin/bridge-client/chat-view'
import { KNOWN_ENGINES } from '@kamin/bridge-contracts/types'
import { EngineIcon } from '../common/EngineIcon'

interface VNodeLike { type: unknown; props: Record<string, unknown> & { children?: unknown } }

function render(node: unknown): VNodeLike {
  let n = node as VNodeLike
  while (typeof n.type === 'function') n = (n.type as (p: unknown) => VNodeLike)(n.props)
  return n
}
function text(node: unknown): string {
  if (node === null || node === undefined || typeof node === 'boolean') return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(text).join('')
  const n = node as VNodeLike
  if (typeof n.type === 'function') return ''
  return text(n.props.children)
}

const marker = (model: string, engine: string): JsonlEntryData =>
  ({ type: 'system', subtype: 'engine_switch', uuid: 'm1', engine, model, content: `→ ${model}` }) as unknown as JsonlEntryData

afterEach(() => {
  engineCatalogs.value = {}
})

it.each(KNOWN_ENGINES)('draws the $name switch with its brand', info => {
  const node = render(SystemEntry({ entry: marker('example', info.id) }))
  const icon = (node.props.children as VNodeLike[]).find(child => child?.type === EngineIcon)!
  expect(icon).toBeDefined()
  const svg = render(icon)
  expect(svg.type).toBe('svg')
  expect(svg.props.style).toMatchObject({ color: info.brandIcon!.color })
  expect(svg.props['data-engine-icon']).toBe(info.id)
})

it('draws the switch with the model name the selector shows', () => {
  const claude = render(SystemEntry({ entry: marker('claude-sonnet-5-5', 'claude') }))
  expect(claude.props['data-engine-switch']).toBe('claude')
  const label = (claude.props.children as VNodeLike[]).find(child => child?.props.class === 'system-divider-model')
  expect(label?.props.title).toBe('Sonnet 5.5')
  expect(text(claude)).toContain('→ Sonnet 5.5')

  receiveEngineModels({
    engine: 'codex',
    models: [{ model: 'gpt-6.1-sol', displayName: 'GPT-6.1-Sol', description: '', isDefault: true }],
  } as never)
  expect(text(render(SystemEntry({ entry: marker('gpt-6.1-sol', 'codex') })))).toContain('→ GPT-6.1-Sol')
})

it.each(KNOWN_ENGINES)('draws the $name hook summary as the switch divider: rules on both sides', info => {
  const entry = {
    type: 'system',
    subtype: 'hook_summary',
    uuid: 'h1',
    engine: info.id,
    hookSummary: [
      { kind: 'hook', event: 'UserPromptSubmit', source: 'user', reason: 'no equivalent event' },
      { kind: 'session-end', event: 'SessionEnd', source: 'user', reason: 'did not run', engine: 'claude' },
    ],
  } as unknown as JsonlEntryData
  const details = render(SystemEntry({ entry }))
  expect(details.props.class).toContain('hook-summary')
  const line = render((details.props.children as VNodeLike[]).find(child => child?.type === 'summary'))
  const kids = (line.props.children as VNodeLike[]).filter(Boolean)
  expect(kids[0]!.props.class).toBe('hook-summary-rule')
  expect(kids[kids.length - 1]!.props.class).toContain('hook-summary-rule-end')
  expect(text(line)).toContain(`1 hook won't run on ${info.name}`)
  expect(text(line)).toContain('1 SessionEnd hook did not finish on Claude')
})

it('falls back to the model id the server wrote, and counts as a drawn row', () => {
  const entry = marker('gpt-unknown', 'codex')
  expect(text(render(SystemEntry({ entry })))).toContain('→ gpt-unknown')
  expect(systemEntryDraws(entry)).toBe(true)
})

it('draws in-engine Antigravity model switch with one divider line matching Claude and Codex', () => {
  receiveEngineModels({
    engine: 'antigravity',
    models: [
      {
        id: 'gemini-4-neon',
        model: 'gemini-4-neon-high',
        displayName: 'Gemini 4 Neon',
        description: '',
        isDefault: true,
        efforts: { medium: 'gemini-4-neon-medium', high: 'gemini-4-neon-high' },
      },
    ],
  } as never)
  const entry = {
    type: 'system',
    subtype: 'engine_switch',
    uuid: 'm-agy-1',
    fromEngine: 'antigravity',
    fromModel: 'gemini-4-carbon-medium',
    engine: 'antigravity',
    model: 'gemini-4-neon-high',
    timestamp: '2026-12-05T12:00:00.000Z',
    content: '→ gemini-4-neon-high',
  } as unknown as JsonlEntryData
  const node = render(SystemEntry({ entry }))
  expect(node.props['data-engine-switch']).toBe('antigravity')
  expect(text(node)).toContain('→ Gemini 4 Neon')
  expect(systemEntryDraws(entry)).toBe(true)
})

it('draws permissions_reset as a quiet status line, never a raw SYSTEM (PERMISSIONS_RESET) card', () => {
  const entry = {
    type: 'system',
    subtype: 'permissions_reset',
    uuid: 'pr-1',
    content: 'Permissions for this chat were reset to the default (Bypass permissions).',
  } as unknown as JsonlEntryData
  const node = render(SystemEntry({ entry }))
  expect(node.props['data-permissions-reset']).toBe('')
  expect(String(node.props.class)).not.toContain('jsonl-entry-system')
  expect(text(node)).toContain('Permissions for this chat were reset to the default (Bypass permissions).')
  expect(text(node)).not.toContain('System')
  expect(text(node)).not.toContain('permissions_reset')
  expect(systemEntryDraws(entry)).toBe(true)
  expect(text(render(SystemEntry({ entry: { ...entry, content: '   ' } })))).toContain('Chat permissions were reset')
})
