import { expect, it } from 'vitest'
import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import { filtersOf, found, inFilter, neededBy, notesOf, sourceName, runsByItself, summaryOf, wasInUse } from './source-choice'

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

it('takes as used what was not turned off, and knows what runs by itself', () => {
  const items = [
    item('hook/1', 'new', { name: 'PreToolUse · Bash', description: 'node guard.mjs' }), item('hook/2', 'new', { off: true }), item('hook/3', 'same'),
    item('plugin/lint', 'new', { hooks: ['Stop', 'PreToolUse'] }), item('plugin/plain'), item('plugin/off', 'new', { off: true, hooks: ['Stop'] }),
  ]
  expect(items.filter(wasInUse).map(({ key }) => key)).toEqual(['hook/1', 'plugin/lint', 'plugin/plain'])
  expect(items.filter(wasInUse).filter(runsByItself).map(({ key }) => key)).toEqual(['hook/1', 'plugin/lint'])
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
    '1.0 → 2.0', 'Different here and there: bringing it replaces what KBridge has', 'Comes along: needed by lint', 'Will still use files in ~/.claude',
  ])
})

it('sums up what there is in a few lines, each with its things', () => {
  const lines = summaryOf([item('rule/style'), item('skill/review'), item('hook/1', 'new', { description: 'node guard.mjs' }), item('skill/deploy'), item('agent/tester')])
  expect(lines.map(({ title, about, items: own }) => [title, about, own.length])).toEqual([
    ['Hooks', expect.stringContaining('node guard.mjs'), 1], ['Skills', 'review, deploy', 2], ['And more', 'Agents, Rules', 2],
  ])
  expect(summaryOf([item('rule/style')]).map(({ title }) => title)).toEqual(['Rules'])
})

it('offers a filter only for a list that falls into parts', () => {
  expect(filtersOf([item('skill/a'), item('skill/b')])).toEqual([])
  expect(filtersOf([item('skill/a', 'same')])).toEqual([])
  expect(filtersOf([item('skill/a'), item('skill/b', 'same')])).toEqual(['all', 'new'])
  expect(filtersOf([item('skill/a'), item('skill/b', 'both')])).toEqual(['all', 'new', 'changed'])
})

it('keeps the automatic command warning when hooks come only with a plugin', () => {
  const plugin = item('plugin/lint', 'new', { hooks: ['Stop'] })
  expect(summaryOf([plugin])[0]!.about).toContain('Only bring plugins you trust')
  expect(summaryOf([plugin], false)[0]!.about).toBe('lint')
})

it('describes a particular file operation only when the source supplies its matcher', () => {
  const from = { id: 'claude' as const, name: 'Example', folder: 'examples' }
  const plugin = item('plugin/format', 'new', { hooks: ['PostToolUse'] })
  expect(notesOf(plugin, undefined, from)).toEqual(['Runs commands automatically after a tool runs'])
  const write = item('hook/a', 'new', { name: 'PostToolUse · Write' })
  expect(sourceName(write)).toBe('After writing a file')
  expect(found(write, 'writing')).toBe(true)
  expect(found(write, 'PostToolUse')).toBe(true)
  expect(sourceName(item('hook/b', 'new', { name: 'Custom · x · y' }))).toBe('Custom · x · y')
})

it('names every server, its target and each project agreement in the short offer', () => {
  const rows = ['one', 'two', 'three', 'four'].map(name => item('connector/' + name, 'new', { description: 'run-' + name }))
  const lines = summaryOf([...rows, item('setting/project-connectors', 'new', { notes: ['Project A — Allow all project servers: true'] }), item('rule/a')])
  expect(lines[0]!.about).toContain('four · run-four')
  expect(lines.map(line => line.about).join(' ')).toContain('Project A — Allow all project servers: true')
})
