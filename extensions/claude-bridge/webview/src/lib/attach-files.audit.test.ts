import { afterEach, expect, it, vi } from 'vitest'
vi.mock('./storage', () => ({ storage: { getItem: () => null, setItem() {}, removeItem() {} } }))
vi.mock('../utils/resize-image', () => ({ resizeImageBase64: vi.fn() }))
import { resizeImageBase64 } from '../utils/resize-image'
import { attachFiles } from './attach-files'
import { draftOwner, draftValue, draftOperations } from './draft-owner'
import type { KaminBridgeApi } from '../../shared/types'
afterEach(() => { for (const op of draftOperations.peek()) op.discard(); vi.restoreAllMocks() })
it.each([true, false])('B3/B4: keeps usable physical bytes and extension (resize succeeds=%s)', async success => {
  const owner = draftOwner('image-' + success)
  vi.mocked(resizeImageBase64).mockImplementation(async () => { if (!success) throw new Error('unsupported decoder'); return { base64: 'SlBFRw==', mime: 'image/jpeg', resized: true, width: 10, height: 10 } })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const saveDroppedFile = vi.fn(async (_bytes, name) => '/saved/' + name)
  attachFiles({ saveDroppedFile } as unknown as KaminBridgeApi,
    [{ name: 'source.webp', type: 'image/webp', arrayBuffer: async () => new TextEncoder().encode('original').buffer } as File], owner)
  await Promise.all(draftOperations.peek().filter(op => op.owner === owner).map(op => op.done))
  expect(draftOperations.peek().filter(op => op.owner === owner)).toEqual([])
  expect(saveDroppedFile.mock.calls[0].slice(0, 2)).toEqual(success ? ['SlBFRw==', 'source.jpg'] : [btoa('original'), 'source.webp'])
  expect(draftValue(owner).attachments[0].name).toBe('source.webp')
})
