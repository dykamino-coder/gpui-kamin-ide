// `workspace:sync` is declared as it is on the wire: the page's request id and
// the file view the browser transport adds, read back by one reader.
import { expect, it } from 'vitest'
import { readWorkspaceSync, withFileView, type WorkspacePageSends } from '../workspace-protocol.js'

it('declares and reads workspace:sync as the browser sends it', () => {
  // What browser-client sends, before and after the transport adds its file view.
  const page: WorkspacePageSends['workspace:sync'] = [{ syncId: 3 }]
  const wire: WorkspacePageSends['workspace:sync'] = withFileView(page[0], 'view-1')
  const older: WorkspacePageSends['workspace:sync'] = []
  expect(wire).toEqual([{ syncId: 3, fileViewId: 'view-1' }])
  expect(readWorkspaceSync(wire)).toEqual({ syncId: 3, fileViewId: 'view-1' })
  expect(readWorkspaceSync(older)).toEqual({})
  expect(withFileView(undefined, 'view-1')).toEqual([{ fileViewId: 'view-1' }])
})

it('reads the messages a page waits for; a list of an older page is absent, not empty', () => {
  expect(readWorkspaceSync([{ waiting: [] }])).toEqual({ waiting: [] })
  expect(readWorkspaceSync([{ waiting: [['tab', 'm1', 'more'], ['tab'], 'm2', ['tab', ''], null] }])).toEqual({ waiting: [['tab', 'm1']] })
  expect(readWorkspaceSync([{ waiting: 'm1' }])).toEqual({})
})

it('drops a sync field of the wrong kind', () => {
  expect(readWorkspaceSync([{ syncId: '3', fileViewId: 7 }])).toEqual({})
  expect(readWorkspaceSync([{ syncId: 0 }])).toEqual({})
  expect(readWorkspaceSync([null])).toEqual({})
})
