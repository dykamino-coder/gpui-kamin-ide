import { afterEach, expect, it, vi } from 'vitest'
import { resizeImage } from './resize-image'

afterEach(() => vi.unstubAllGlobals())

function decode(width: number, height: number) {
  const bitmap = { width, height, close: vi.fn() }
  const drawImage = vi.fn()
  const canvas = {
    width: 0, height: 0, getContext: () => ({ drawImage }),
    toBlob: (done: BlobCallback, type: string) => done(new Blob([], { type })),
  }
  vi.stubGlobal('createImageBitmap', vi.fn(async () => bitmap))
  vi.stubGlobal('document', { createElement: () => canvas })
  return { bitmap, drawImage }
}

it('keeps small input bytes and releases the decoder', async () => {
  const { bitmap, drawImage } = decode(1920, 1400)
  expect(await resizeImage(new File([], 'edge.png'), 'image/png')).toBeNull()
  expect(drawImage).not.toHaveBeenCalled()
  expect(bitmap.close).toHaveBeenCalledOnce()
})

it('preserves a pixel on the short edge and the PNG format', async () => {
  const { bitmap, drawImage } = decode(1, 6000)
  const output = await resizeImage(new File([], 'strip.png'), 'image/png')
  expect(output?.type).toBe('image/png')
  expect(drawImage).toHaveBeenCalledWith(bitmap, 0, 0, 1, 1920)
  expect(bitmap.close).toHaveBeenCalledOnce()
})

it('releases the decoded bitmap even if drawing fails', async () => {
  const { bitmap, drawImage } = decode(4000, 2000)
  drawImage.mockImplementation(() => { throw new Error('canvas failed') })
  await expect(resizeImage(new File([], 'large.jpg'), 'image/jpeg')).rejects.toThrow('canvas failed')
  expect(bitmap.close).toHaveBeenCalledOnce()
})
