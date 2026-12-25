import 'reflect-metadata'
import { expect, it, vi } from 'vitest'
import * as archives from '../pty/transcript-archive'
import * as manifests from './manifest'
import { archiveConversation } from './segment-restore'

it('archives a repeatedly resumed file once, retaining distinct native paths in order', async () => {
  const ref = { dir: 'root', id: 'logical' }
  const a = { settingsDir: 'left', nativeId: 'a' }
  const b = { settingsDir: 'right', nativeId: 'b' }
  const moved = { ...a, settingsDir: 'moved' }
  const segments = Array.from({ length: 500 }, () => [a, b]).flat()
  const manifest = vi.spyOn(manifests, 'manifestLayout').mockReturnValue({ ...ref, segments: [...segments, moved, a] })
  const write = vi.spyOn(archives, 'archiveTranscript').mockResolvedValue(true)
  try {
    await archiveConversation(ref)
    expect(write.mock.calls.map(([, id]) => id)).toEqual(['logical', 'a', 'b', 'a', 'a'])
  } finally {
    write.mockRestore()
    manifest.mockRestore()
  }
})
