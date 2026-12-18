import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { testDirectory } from '../../../test-support/test-directory.mts'
import { NavigationStore } from './navigation-store'

it('reopens the published journal on disk after adding, accepting and deleting sources', async () => {
  const home = await testDirectory(path.join(os.tmpdir(), 'codex-navigation-store-'))
  try {
    const file = path.join(home, 'navigation.json')
    const store = new NavigationStore(file)
    store.remember('first', { text: 'original', attachments: [] })
    store.accepted('first', 'turn')
    store.remember('steer', { text: 'follow-up', attachments: [] })
    store.accepted('steer', 'turn')
    const reopened = new NavigationStore(file)
    expect(reopened.state).toEqual(store.state)
    expect(reopened.source('turn')?.[0]).toBe('first')
    reopened.update((state) => {
      delete state.sources.first
    })
    expect(new NavigationStore(file).state).toEqual(reopened.state)
    expect(new NavigationStore(file).state.sources.steer?.draft.text).toBe('follow-up')
  } finally {
    await fs.promises.rm(home, { recursive: true, force: true })
  }
})
