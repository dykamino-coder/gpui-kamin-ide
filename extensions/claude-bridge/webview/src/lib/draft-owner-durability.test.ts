// A native draft's save has an outcome the user can see, and its attachments
// are stored as compact references with previews kept apart (W05).
import { afterEach, expect, it, vi } from 'vitest'
import { storage } from './storage'
import { draftOwner, draftSaveFailures, draftValue, flushOwnedDraft, retryDraftSave, writeDraft } from './draft-owner'

const image = { path: 'C:/shots/a.png', name: 'a.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }
const file = { path: 'C:/src/b.ts', name: 'b.ts', ext: 'ts' }
afterEach(() => { vi.restoreAllMocks() })

it('stores attachment references without their previews, and brings the previews back on restore', () => {
  const owner = draftOwner('dur-1')
  writeDraft(owner, { text: 'see these', attachments: [image, file] })
  flushOwnedDraft(owner)
  expect(JSON.parse(storage.getItem('input-attachments:dur-1')!)).toEqual([
    { path: image.path, name: image.name, ext: image.ext }, file,
  ])
  expect(storage.getItem('input-attachment-previews:dur-1')).toContain(image.dataUri)

  // Another document of the same tab restores the draft from storage.
  storage.setItem('input-attachments:dur-2', storage.getItem('input-attachments:dur-1')!)
  storage.setItem('input-attachment-previews:dur-2', storage.getItem('input-attachment-previews:dur-1')!)
  expect(draftValue(draftOwner('dur-2')).attachments).toEqual([image, file])
})

it('a save that fails is reported and written again by Retry', () => {
  const owner = draftOwner('dur-3')
  const set = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('state too large') })
  writeDraft(owner, { text: 'keep me', attachments: [] })
  flushOwnedDraft(owner)
  expect(draftSaveFailures.value.get('dur-3')).toMatchObject({ kind: 'save' })
  expect(draftSaveFailures.value.get('dur-3')?.reason).toContain('state too large')
  set.mockRestore()
  retryDraftSave('dur-3')
  expect(storage.getItem('input-draft:dur-3')).toBe('keep me')
  expect(draftSaveFailures.value.has('dur-3')).toBe(false)
})

it('saved attachments that cannot be read are reported, not passed off as none', () => {
  storage.setItem('input-attachments:dur-4', '{')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(draftValue(draftOwner('dur-4')).attachments).toEqual([])
  expect(draftSaveFailures.value.get('dur-4')).toMatchObject({ kind: 'read' })
})
