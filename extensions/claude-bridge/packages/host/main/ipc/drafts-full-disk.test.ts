// A disk that is full for a moment: the page and the store it saves into.
import { call, config, dir } from './draft-channels.test-support'
import fs from 'node:fs'
import { expect, it, vi } from 'vitest'
import { connectWorkspaceDrafts } from '@kamin/bridge-client/composer'
import { registerDraftsIPC } from './drafts'

function register() {
  registerDraftsIPC({ storageDir: () => dir, config: () => config,
    published: () => {}, tabIds: () => ['tab-1'] })
}

it('one refused fsync does not stop the saving of a draft', async () => {
  register()
  const updates: unknown[] = []
  const page = connectWorkspaceDrafts({
    invoke: async (channel, ...args) => {
      if (channel === 'workspace:draft:update') updates.push(args)
      return call(channel, ...args)
    },
    on: () => () => {},
  })
  const shown = vi.fn()
  page.client.watch('tab-1', shown)
  await vi.waitFor(() => expect(shown).toHaveBeenCalled())

  const open = fs.promises.open
  const full = vi.spyOn(fs.promises, 'open').mockImplementation(async (...args: Parameters<typeof open>) => {
    const file = await open(...args)
    file.sync = async () => { throw Object.assign(new Error('ENOSPC: no space left on device, fsync'), { code: 'ENOSPC' }) }
    return file
  })
  page.client.save('tab-1', { text: 'typed on a full disk', attachments: [] })
  await vi.waitFor(() => expect(page.client.status('tab-1')).toBe('unsaved'))
  full.mockRestore()
  page.client.save('tab-1', { text: 'typed on a full disk, and after it', attachments: [] })
  await vi.waitFor(() => expect(page.client.status('tab-1')).toBe('saved'), 5000)
  page.dispose()
  expect(updates).toHaveLength(2)

  // The host starts again from the same storage.
  register()
  expect(call('workspace:draft:get', 'tab-1')).toMatchObject({
    revision: 1, value: { text: 'typed on a full disk, and after it' } })
})
