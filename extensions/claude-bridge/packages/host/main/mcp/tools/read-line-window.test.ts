import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, describe, expect, it } from 'vitest'
import { lineWindow, readLineWindow } from './read-range'

// Both ways of cutting a range must number and cut lines exactly as `split('\n')` did.
function reference(text: string, offset: number, limit: number) {
  const all = text.split('\n')
  const lines = offset >= all.length ? [] : all.slice(offset, offset + limit)
  return { lines, more: lines.length > 0 && offset + lines.length < all.length, total: all.length }
}

describe('lineWindow', () => {
  const texts = ['', 'a', 'a\n', 'a\nb', 'a\nb\n', '\n\n\n', 'x\r\ny\r\n', 'one\ntwo\nthree\nfour\nfive']
  for (const text of texts)
    for (const offset of [0, 1, 2, 3, 4, 6])
      for (const limit of [1, 2, 3, 2000])
        it(`${JSON.stringify(text)} offset ${offset} limit ${limit}`, () => {
          const got = lineWindow(text, offset, limit)
          const want = reference(text, offset, limit)
          expect(got.lines).toEqual(want.lines)
          expect(got.more).toBe(want.more)
          expect(got.total()).toBe(want.total)
        })
})

describe('readLineWindow', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'read-range-'))
  afterAll(() => fs.rmSync(dir, { recursive: true, force: true }))
  const file = (name: string, data: string | Buffer) => {
    const p = path.join(dir, name)
    fs.writeFileSync(p, data)
    return p
  }
  // Exercise multibyte and wide characters across chunk boundaries.
  const big = Array.from({ length: 30_000 }, (_, i) => `строка ${i} ✓ ${'ж'.repeat(i % 7)}`).join('\n') + '\n'
  const cases: [string, string, Buffer][] = [
    ['big', big, Buffer.from(big)],
    ['le', big, Buffer.from('\ufeff' + big, 'utf16le')],
    ['be', big, Buffer.from('\ufeff' + big, 'utf16le').swap16()],
    ['big-bom', big, Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(big)])],
    ['crlf', big.replaceAll('\n', '\r\n'), Buffer.from(big.replaceAll('\n', '\r\n'))],
    ['no-final-newline', 'a\nb\nc', Buffer.from('a\nb\nc')],
  ]
  for (const [name, text, bytes] of cases)
    for (const [offset, limit] of [[0, 3], [14_999, 50], [29_998, 5], [30_000, 5], [40_000, 5], [1, 2000]] as const)
      for (const countAll of [true, false])
        it(`${name} offset ${offset} limit ${limit} countAll ${countAll}`, async () => {
          const got = (await readLineWindow(file(name, bytes), offset, limit, countAll))!
          const want = reference(text, offset, limit)
          expect(got.lines).toEqual(want.lines)
          expect(got.more).toBe(want.more)
          if (countAll || !got.more) expect(got.total()).toBe(want.total)
        })

  it.each([0, 1, 2, 3])('counts dense UTF-8 rows at word alignment %i', async padding => {
    // U+008A encodes as C2 8A. Its second byte looks like LF if the high bit is lost.
    const text = 'x'.repeat(padding) + '\n'.repeat(64) + '\u008a\n\n\n\nж\n'.repeat(400) + 'tail'
    const source = file('dense-' + padding, text)
    for (const offset of [65, 66, 67, 68, 1001, 2063, 2064, 2065]) {
      const got = (await readLineWindow(source, offset, 3, true))!
      const want = reference(text, offset, 3)
      expect(got.lines).toEqual(want.lines)
      expect(got.total()).toBe(want.total)
    }
  })

  it.each(['le', 'be'])('only treats aligned LF as a newline in UTF-16%s', async order => {
    const text = '\u0a00\u010a\u0a0a😀\r\nlast\n' + '\u010a\n'.repeat(500)
    const bytes = Buffer.from('\ufeff' + text, 'utf16le')
    const source = file('aligned-' + order, order === 'be' ? bytes.swap16() : bytes)
    const got = (await readLineWindow(source, 0, 2, true))!
    expect(got.lines).toEqual(['\u0a00\u010a\u0a0a😀\r', 'last'])
    expect(got.total()).toBe(503)
  })

  it('identifies binary files from the prefix', async () => {
    expect(await readLineWindow(file('bin', Buffer.from([65, 0, 66, 10])), 0, 2, true)).toBeNull()
  })
})
