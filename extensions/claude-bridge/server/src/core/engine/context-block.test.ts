//! Bridge's signed blocks in one text: several before the words, one after them, and foreign look-alikes.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, expect, it, vi } from 'vitest'
import {
  signedContexts,
  withContextBlock,
  withLeadingContextBlock,
  withoutContextBlocks,
  withoutSignedPrefix,
} from './context-block'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'context-block-'))
vi.spyOn(os, 'homedir').mockReturnValue(home)
afterAll(() => {
  vi.restoreAllMocks()
  fs.rmSync(home, { recursive: true, force: true })
})

const both = () => withContextBlock(withLeadingContextBlock(withLeadingContextBlock('words', 'two'), 'one'), 'three')

it('hides every signed block, also two in front of the words', () => {
  expect(signedContexts(both())).toEqual(['one', 'two', 'three'])
  expect(withoutContextBlocks(both())).toBe('words')
})

it('removes one family of blocks and keeps the others whole', () => {
  const left = withoutSignedPrefix(both(), 'two')
  expect(signedContexts(left)).toEqual(['one', 'three'])
  expect(withoutContextBlocks(left)).toBe('words')
})

it('leaves a block with a foreign signature and one inside a line in the text', () => {
  const foreign = both().replace(/hmac=[a-f0-9]{4}/g, 'hmac=0000')
  expect(withoutContextBlocks(foreign)).toBe(foreign)
  const inline = `see ${withLeadingContextBlock('words', 'one')}`
  expect(withoutContextBlocks(inline)).toBe(inline)
})
