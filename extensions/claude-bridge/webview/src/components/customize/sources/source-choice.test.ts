import { expect, it } from 'vitest'
import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import { found, idleHooks, inFilter, neededBy, notesOf, wasInUse } from './source-choice'

const item = (key: string, state: SourceItem['state'] = 'new', more: Partial<SourceItem> = {}): SourceItem =>
  ({ key, kind: key.split('/')[0] as SourceItem['kind'], name: key.split('/')[1]!, state, ...more })

it('brings along what a chosen thing does not work without, and what that one needs, if Bridge has none', () => {
  const items = [
    item('plugin/lint', 'new', { needs: ['marketplace/shop', 'plugin/base', 'marketplace/mine'] }),
    item('plugin/base', 'removed', { needs: ['marketplace/shop'] }),
    item('marketplace/shop'), item('marketplace/mine', 'both'), item('plugin/other', 'new', { needs: ['marketplace/shop'] }),
  ]
  expect([...neededBy(items, new Set(['plugin/lint']))]).toEqual([['marketplace/shop', ['lint', 'base']], ['plugin/base', ['lint']]])
  expect(neededBy(items, new Set()).size).toBe(0)
})

it('ends where two plugins need each other', () => {
  const items = [item('plugin/a', 'new', { needs: ['plugin/b'] }), item('plugin/b', 'new', { needs: ['plugin/a'] })]
  expect([...neededBy(items, new Set(['plugin/a'])).keys()]).toEqual(['plugin/b', 'plugin/a'])
})

it('takes as used what was not turned off, and names its hooks', () => {
  const items = [
    item('hook/1', 'new', { name: 'PreToolUse · Bash', description: 'node guard.mjs' }), item('hook/2', 'new', { off: true }), item('hook/3', 'same'),
    item('plugin/lint', 'new', { hooks: ['Stop', 'PreToolUse'] }), item('plugin/plain'), item('plugin/off', 'new', { off: true, hooks: ['Stop'] }),
  ]
  expect(items.filter(wasInUse).map(({ key }) => key)).toEqual(['hook/1', 'plugin/lint', 'plugin/plain'])
  expect(idleHooks(items)).toEqual(['PreToolUse · Bash: node guard.mjs', 'plugin lint: Stop, PreToolUse'])
})

it('shows a failed thing in every filter and finds it by its words', () => {
  const states = (filter: 'new' | 'changed') => (['new', 'changed', 'both', 'kept', 'removed', 'same', 'gone'] as const).filter(state => inFilter(item('skill/a', state), filter))
  expect(states('new')).toEqual(['new'])
  expect(states('changed')).toEqual(['changed', 'both', 'kept'])
  expect(inFilter(item('skill/a', 'gone', { error: 'x' }), 'new')).toBe(true)
  const review = item('skill/review', 'new', { description: 'Reads a Change' })
  expect([found(review, 'change REV'), found(review, ''), found(review, 'write')]).toEqual([true, true, false])
})

it('says what bringing it means', () => {
  expect(notesOf(item('plugin/a', 'both', { change: '1.0 → 2.0', leadsBack: true }), ['lint'], { id: 'claude', name: 'Claude Code', folder: '~/.claude' })).toEqual([
    '1.0 → 2.0', 'Different here and there: bringing it replaces what Bridge has', 'Comes along: needed by lint', 'Will still use files in ~/.claude',
  ])
})
