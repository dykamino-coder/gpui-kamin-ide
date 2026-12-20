import { describe, expect, it } from 'vitest'
import { acceptModelNotes, forgetModelNotes, noteForModel, pendingModelNotes } from './model-notes'
import { clearHookNotices } from '../hooks/hook-notices'

describe('lines for the model', () => {
  it('keeps each line once per chat, in order, until it is delivered', () => {
    noteForModel('notes-a', 'first')
    noteForModel('notes-a', 'second')
    noteForModel('notes-a', 'first')
    expect(pendingModelNotes('notes-a')).toEqual(['first', 'second'])
    acceptModelNotes('notes-a', 1)
    expect(pendingModelNotes('notes-a')).toEqual(['second'])
    noteForModel('notes-a', 'first')
    expect(pendingModelNotes('notes-a')).toEqual(['second'])
    forgetModelNotes('notes-a')
  })

  it('keeps the lines of one chat apart from another', () => {
    noteForModel('notes-b', 'only b')
    expect(pendingModelNotes('notes-c')).toEqual([])
    forgetModelNotes('notes-b')
  })

  it('forgets a chat that ended, so the same line can be told to a new chat of that id', () => {
    noteForModel('notes-d', 'gone')
    clearHookNotices('notes-d')
    expect(pendingModelNotes('notes-d')).toEqual([])
    noteForModel('notes-d', 'gone')
    expect(pendingModelNotes('notes-d')).toEqual(['gone'])
    forgetModelNotes('notes-d')
  })
})
