// @vitest-environment jsdom
//! Дерево сохраняет путь фокуса, а подтверждение файла отделено от навигации.
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { afterEach, expect, it, vi } from 'vitest'
import { SyncTree } from './SyncTree'
import * as index from './tree-index'
import type { SyncTreePayload } from './sync-format'

const root = document.createElement('div')
afterEach(() => {
  act(() => render(null, root))
  root.remove()
  vi.restoreAllMocks()
})

function fixture(dirs: number, files: number): SyncTreePayload {
  const tree = Array.from({ length: dirs }, (_, i) => ({
    name: 'dir' + i, type: 'dir' as const,
    children: Array.from({ length: files }, (_, j) => ({ name: 'file' + j, type: 'file' as const, size: 12 })),
  }))
  return { tokenId: 'fixture', user: { path: '/user', tree, exists: true }, basePath: '/', projects: [] }
}

function mount(data: SyncTreePayload) {
  document.body.append(root)
  const onSelect = vi.fn()
  const show = (data: SyncTreePayload, selectedAbs: string | null = null) =>
    act(() => render(<SyncTree data={data} onSelect={onSelect} selectedAbs={selectedAbs} />, root))
  show(data)
  const tree = root.querySelector<HTMLElement>('[role=tree]')!
  tree.focus()
  const active = () => document.getElementById(tree.getAttribute('aria-activedescendant')!)!
  const press = (...keys: string[]) => {
    for (const key of keys) act(() => { tree.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
  }
  return { tree, active, press, show, onSelect }
}

it.each([[30, 50], [1, 3000]])('windows %i directories with %i files and selects once', (dirs, files) => {
  const data = fixture(dirs, files)
  const { tree, active, press, show, onSelect } = mount(data)
  const bounded = () => expect(tree.querySelectorAll('[role=treeitem]').length).toBeLessThanOrEqual(20)
  bounded()
  expect(tree.textContent).not.toContain('file0')
  expect(root.querySelectorAll('[tabindex="0"]')).toHaveLength(1)
  press('End')
  expect(active().getAttribute('aria-expanded')).toBe('false')
  press('ArrowRight', 'End')
  bounded()
  expect(active().getAttribute('aria-level')).toBe('3')
  expect(active().getAttribute('aria-posinset')).toBe(String(files))
  expect(onSelect).not.toHaveBeenCalled()
  press('Enter')
  const path = `dir${dirs - 1}/file${files - 1}`
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ absPath: '/user/' + path, label: 'users/fixture/' + path })
  const parse = vi.spyOn(index, 'treeIndex')
  for (let i = 0; i < 30; i++) show(data, '/user/dir0/file' + i)
  expect(parse).not.toHaveBeenCalled()
  const y = tree.scrollTop
  show(fixture(dirs, files), '/user/' + path)
  expect(tree.scrollTop).toBe(y)
  expect(active().getAttribute('aria-selected')).toBe('true')
  show(fixture(dirs, files - 1))
  expect(active().textContent).toBe('dir' + (dirs - 1))
  expect(document.activeElement).toBe(tree)
  press('ArrowLeft')
  expect(active().getAttribute('aria-expanded')).toBe('false')
  press('Home')
  expect(tree.scrollTop).toBe(0)
})

it('opens small branches, keeps explicit collapse on refresh and preserves project labels', () => {
  const data = fixture(1, 1)
  data.projects.push({ path: '/p', projectPath: 'sample/project', tree: [{ name: 'note', type: 'file' }] })
  const { tree, active, press, show, onSelect } = mount(data)
  expect(tree.textContent).toContain('file0')
  press('ArrowDown', 'ArrowRight', 'ArrowLeft', ' ')
  expect(tree.textContent).not.toContain('file0')
  show(structuredClone(data))
  expect(active().getAttribute('aria-expanded')).toBe('false')
  press('End')
  act(() => active().click())
  expect(onSelect).toHaveBeenCalledExactlyOnceWith({ absPath: '/p/note', label: 'note' })
})
