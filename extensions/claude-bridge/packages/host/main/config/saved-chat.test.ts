// The history knows every open chat, so closing a tab never loses it (INC-2026-0354).
import { expect, test, vi } from 'vitest'
import type { SavedSession } from '../../shared/types'
import type { Tab } from '../tabs/tab'
import { rememberOpened } from './saved-chat'

test('an opened chat that the list lost comes back with its own time, and a listed one stays as it is', () => {
  const saved: SavedSession[] = []
  const history = {
    getSavedSessions: () => saved,
    addSavedSession: vi.fn((entry: SavedSession) => { saved.unshift(entry) }),
  }
  const tab = (conversationId?: string) => ({
    id: 'tab', label: '#1', sessionTitle: 'Old work', folderName: 'w', config: { cwd: '/w' }, createdAt: '2026-12-01T10:00:00Z', conversationId,
    connection: { getEngine: () => 'claude', getPermissionSelection: () => undefined },
  }) as unknown as Tab
  rememberOpened(history, tab())
  expect(saved).toEqual([])
  rememberOpened(history, tab('lost'))
  expect(saved).toMatchObject([{ conversationId: 'lost', label: 'Old work', cwd: '/w', lastActivity: '2026-12-01T10:00:00Z' }])
  rememberOpened(history, tab('lost'))
  expect(history.addSavedSession).toHaveBeenCalledOnce()
})