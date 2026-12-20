// A native draft's save has an outcome the user can see, and its attachments
// are stored as compact references with previews kept apart (W05).
import { afterEach, expect, it, vi } from 'vitest'
import { vscodeApi } from './webview-api'
import { storage } from './storage'
import { applyDraftResult, bindOwnedDraft, draftOwner, draftSaveFailures, draftValue, flushOwnedDraft, restoreOwnedDraft, returnToDraft, retryDraftSave, writeDraft } from './draft-owner'

it('merges late file results with newer text and files saved while detached', () => {
  const owner = draftOwner('dur-late')
  storage.setItem('input-draft:dur-late', 'newer text')
  storage.setItem('input-attachments:dur-late', JSON.stringify([file]))
  const late = { path: '/later.txt', name: 'later.txt', ext: 'txt' }
  applyDraftResult(owner, 'late', { attachments: [late] })
  flushOwnedDraft(owner)
  expect(draftValue(owner)).toEqual({ text: 'newer text', attachments: [file, late] })
  expect(JSON.parse(storage.getItem('input-attachments:dur-late')!)).toHaveLength(2)
})

it('retains a local preview across rebinding when storage rejected only the preview', () => {
  const owner = draftOwner('dur-rebind')
  const set = vscodeApi.setState.bind(vscodeApi)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(vscodeApi, 'setState').mockImplementation(value => {
    if (JSON.stringify(value).includes(image.dataUri)) throw new Error('quota')
    set(value)
  })
  writeDraft(owner, { text: '', attachments: [image] })
  flushOwnedDraft(owner)
  bindOwnedDraft(owner.tabId, () => {})()
  expect(draftValue(owner).attachments).toEqual([image])
})

const image = { path: 'C:/shots/a.png', name: 'a.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }
const file = { path: 'C:/src/b.ts', name: 'b.ts', ext: 'ts' }
afterEach(() => { vi.restoreAllMocks() })

it('publishes text and attachment references once and skips unchanged writes', () => {
  const owner = draftOwner('dur-batch')
  const save = vi.spyOn(vscodeApi, 'setState')
  writeDraft(owner, { text: 'together', attachments: [file] })
  flushOwnedDraft(owner)
  writeDraft(owner, { text: 'together', attachments: [{ ...file }] })
  flushOwnedDraft(owner)
  expect(save).toHaveBeenCalledTimes(1)
})

it('keeps the last accepted snapshot and retries a rejected deletion', () => {
  const owner = draftOwner('dur-delete')
  writeDraft(owner, { text: 'before', attachments: [file] })
  flushOwnedDraft(owner)
  const save = vi.spyOn(vscodeApi, 'setState').mockImplementationOnce(() => { throw new Error('busy') })
  writeDraft(owner, { text: '', attachments: [] })
  flushOwnedDraft(owner)
  expect(storage.getItem('input-draft:dur-delete')).toBe('before')
  expect(draftSaveFailures.value.get(owner.tabId)?.kind).toBe('save')
  retryDraftSave(owner.tabId)
  expect(save).toHaveBeenCalledTimes(2)
  expect(storage.getItem('input-draft:dur-delete')).toBeNull()
  expect(storage.getItem('input-attachments:dur-delete')).toBeNull()
})

it('keeps unreadable references and their warning across text edits and tab switches', () => {
  const key = 'input-attachments:dur-unreadable'
  storage.setItem(key, '{')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const owner = draftOwner('dur-unreadable')
  writeDraft(owner, { ...draftValue(owner), text: 'keep' })
  flushOwnedDraft(owner)
  bindOwnedDraft(owner.tabId, () => {})()
  flushOwnedDraft(owner)
  expect(storage.getItem(key)).toBe('{')
  expect(draftSaveFailures.value.get(owner.tabId)?.kind).toBe('read')
  expect(storage.getItem('input-draft:dur-unreadable')).toBe('keep')
})

it('keeps the accepted draft usable when preview bytes exceed the host quota', () => {
  const owner = draftOwner('dur-preview')
  const set = vscodeApi.setState.bind(vscodeApi)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(vscodeApi, 'setState').mockImplementation(value => {
    if (JSON.stringify(value).includes(image.dataUri)) throw new Error('quota')
    set(value)
  })
  const attachments = [image]
  writeDraft(owner, { text: 'before', attachments })
  flushOwnedDraft(owner)
  writeDraft(owner, { text: 'after', attachments })
  flushOwnedDraft(owner)
  expect(storage.getItem('input-attachment-previews:dur-preview')).toBeNull()
  expect(storage.getItem('input-draft:dur-preview')).toBe('after')
  expect(storage.getItem('input-attachments:dur-preview')).toContain(image.path)
  expect(draftSaveFailures.value.has(owner.tabId)).toBe(false)
})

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

it('keeps an unsaved draft across a tab switch and retry', () => {
  const owner = draftOwner('dur-switch')
  const set = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('full') })
  writeDraft(owner, { text: 'my latest text', attachments: [file] })
  flushOwnedDraft(owner)
  set.mockRestore()
  const apply = vi.fn()
  const detach = bindOwnedDraft(owner.tabId, apply)
  try {
    expect(apply).toHaveBeenCalledWith({ text: 'my latest text', attachments: [file] })
    retryDraftSave(owner.tabId)
    expect(storage.getItem('input-draft:dur-switch')).toBe('my latest text')
    expect(JSON.parse(storage.getItem('input-attachments:dur-switch')!)).toEqual([file])
  } finally { detach() }
})

it('rewrites text reverted after the attachment part of a save failed', () => {
  const owner = draftOwner('dur-partial')
  writeDraft(owner, { text: 'original', attachments: [] })
  flushOwnedDraft(owner)
  const save = storage.setItem.bind(storage)
  const set = vi.spyOn(storage, 'setItem').mockImplementation((key, value) => {
    if (key.startsWith('input-attachments:')) throw new Error('full')
    save(key, value)
  })
  writeDraft(owner, { text: 'intermediate', attachments: [file] })
  flushOwnedDraft(owner)
  set.mockRestore()
  writeDraft(owner, { text: 'original', attachments: [file] })
  flushOwnedDraft(owner)
  expect(storage.getItem('input-draft:dur-partial')).toBe('original')
  expect(draftSaveFailures.value.has(owner.tabId)).toBe(false)
})

it('acknowledges a restoration only after it saves and allows the same offer to retry', async () => {
  const tab = 'dur-offer'
  const value = { text: 'restore', attachments: [file] }
  const set = vi.spyOn(storage, 'setItem').mockImplementationOnce(() => { throw new Error('full') })
  await expect(restoreOwnedDraft(tab, value, 'offer')).rejects.toThrow('save')
  expect(draftValue(draftOwner(tab))).toEqual(value)
  set.mockRestore()
  await expect(restoreOwnedDraft(tab, value, 'offer')).resolves.toBe(true)
  expect(storage.getItem('input-draft:' + tab)).toBe(value.text)
  await expect(restoreOwnedDraft(tab, value, 'offer')).resolves.toBe(false)
})

it('saved attachments that cannot be read are reported, not passed off as none', () => {
  storage.setItem('input-attachments:dur-4', '{')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(draftValue(draftOwner('dur-4')).attachments).toEqual([])
  expect(draftSaveFailures.value.get('dur-4')).toMatchObject({ kind: 'read' })
})

it('keeps verified image paths without duplicating their bytes in native storage', () => {
  const owner = draftOwner('dur-upload')
  const path = 'C:/chat-images/bridge-upload-' + 'a'.repeat(64) + '/payload/a.png'
  writeDraft(owner, { text: 'preview', attachments: [{ ...image, path }] })
  flushOwnedDraft(owner)
  expect(storage.getItem('input-attachment-previews:dur-upload')).toBeFalsy()
  expect(JSON.parse(storage.getItem('input-attachments:dur-upload')!)).toEqual([{ path, name: 'a.png', ext: 'png' }])
})

it('applies a returned operation once per tab, including equal IDs in separate chats', () => {
  for (const id of ['return-a', 'return-b']) {
    const value = { text: 'returned', attachments: [] }
    expect(returnToDraft(id, 'shared-operation', value)).toBe(true)
    expect(returnToDraft(id, 'shared-operation', value)).toBe(false)
    expect(draftValue(draftOwner(id)).text).toBe('returned')
  }
})
