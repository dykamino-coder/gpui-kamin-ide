// @vitest-environment jsdom
import { afterEach, expect, it } from 'vitest'
import { render } from 'preact'
import { act } from 'preact/test-utils'
import { TodoList } from './TodoList'
import { TodoWriteRender } from '../jsonl-viewer/tool-renderers/TodoWriteRender'
import { activeTabId } from '../../signals/tabs'
import { appendJsonlEntries, forgetJsonlTab } from '../../signals/jsonl'
import type { TodoItem } from '@kamin/bridge-client/transcript'

const root = document.createElement('div')
const tab = 'todo-panel'
let seq = 0
function replace(todos: TodoItem[]) {
  const id = String(++seq)
  act(() => {
    appendJsonlEntries(tab, [{
      type: 'assistant', uuid: id, message: { role: 'assistant', content: [
        { type: 'tool_use', name: 'TodoWrite', input: { todos }, id },
      ] },
    }])
  })
}

afterEach(() => {
  act(() => render(null, root))
  forgetJsonlTab(tab)
})

it('updates rows at group boundaries, including active labels, then shrinks and clears', () => {
  activeTabId.value = tab
  act(() => render(<TodoList />, root))
  const items: TodoItem[] = Array.from({ length: 201 }, (_, i) => ({ content: 'row-' + i, status: 'pending' }))
  replace(items)
  expect(root.textContent).toContain('row-200')
  items[19] = { content: 'updated', status: 'completed' }
  items[20] = { content: 'hidden', status: 'in_progress', activeForm: 'running' }
  replace(items)
  expect(root.textContent).toContain('1 of 201 done')
  expect(root.textContent).toContain('updated')
  expect(root.textContent).toContain('running')
  replace(items.map(t => t.activeForm ? { ...t, activeForm: 'new label' } : t))
  expect(root.textContent).toContain('new label')
  replace(items.slice(0, 1))
  expect(root.textContent).toContain('0 of 1 done')
  expect(root.textContent).not.toContain('row-200')
  replace([])
  expect(root.textContent).toContain('No todos')
})

it.each([null, { content: 'bad', status: 'deleted' }])('renders malformed tool input safely (%j)', bad => {
  act(() => render(<TodoWriteRender input={{ todos: [bad] }} />, root))
  expect(root.textContent).toContain('Invalid todos[0]')
})
