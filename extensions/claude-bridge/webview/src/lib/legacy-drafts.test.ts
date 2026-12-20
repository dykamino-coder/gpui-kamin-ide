import { afterEach, expect, it } from 'vitest'
import { storage } from './storage'
import { clearLegacyDraft, readLegacyDraft } from './legacy-drafts'

afterEach(() => clearLegacyDraft('tab'))

it('reads a draft the panel kept itself once, checked by the draft contract, keeping every word', () => {
  storage.setItem('input-draft:tab', 'half a thought')
  storage.setItem('input-attachments:tab', JSON.stringify([
    { path: '/w/shot.png', name: 'shot.png', ext: 'png' },
    { path: '/w/old.pdf' },
  ]))
  storage.setItem('input-attachment-previews:tab', JSON.stringify({ '/w/shot.png': 'data:image/png;base64,AAAA' }))
  expect(readLegacyDraft('tab')).toEqual({
    draft: { text: 'half a thought', attachments: [{ path: '/w/shot.png', name: 'shot.png', ext: 'png', dataUri: 'data:image/png;base64,AAAA' }] },
    notice: 'Not returned to the draft: old.pdf (incomplete file reference; attach it again).',
  })
  clearLegacyDraft('tab')
  expect(readLegacyDraft('tab')).toBeUndefined()
})

it('an unreadable attachment list is reported and the text still comes back', () => {
  storage.setItem('input-draft:tab', 'still here')
  storage.setItem('input-attachments:tab', '{broken')
  expect(readLegacyDraft('tab')).toEqual({ draft: { text: 'still here', attachments: [] },
    notice: 'Earlier draft attachments could not be read; attach them again.' })
})
