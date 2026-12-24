import { expect, it } from 'vitest'
import { readCapped } from './web'
import { PageDecoder } from './web-encoding'

const privet1251 = Buffer.from([0xcf, 0xf0, 0xe8, 0xe2, 0xe5, 0xf2])
const page = (head: string, text = privet1251) => Buffer.concat([Buffer.from(head, 'latin1'), text])
const read = (bytes: Buffer, contentType: string, step = bytes.length) => {
  const decoder = new PageDecoder(contentType)
  let text = ''
  for (let at = 0; at < bytes.length; at += step) text += decoder.write(bytes.subarray(at, at + step))
  return text + decoder.end()
}

it.each([
  ['Content-Type', privet1251, 'text/html; charset=windows-1251'],
  ['a quoted Content-Type', privet1251, 'text/plain; charset="cp1251"'],
  ['meta charset', page('<!doctype html><meta charset="windows-1251">'), 'text/html'],
  ['meta http-equiv', page('<meta http-equiv="Content-Type" content="text/html; charset=windows-1251">'), 'text/html'],
  ['the XML declaration', page('<?xml version="1.0" encoding="windows-1251"?>'), 'application/rss+xml'],
  ['a UTF-16 mark', Buffer.from('\ufeffПривет', 'utf16le'), 'text/html; charset=utf-8'],
  ['nothing (UTF-8)', Buffer.from('Привет'), 'text/html'],
  ['a name nobody knows', Buffer.from('Привет'), 'text/html; charset=nonsense'],
])('reads a page whose encoding comes from %s', (_from, bytes, contentType) => {
  expect(read(bytes, contentType)).toMatch(/Привет$/)
  expect(read(bytes, contentType, 1)).toMatch(/Привет$/)
})

it('reads long pages the same however they arrive', () => {
  const text = 'Привет, мир. '.repeat(500)
  for (const step of [1, 1023, 1024, 1025, 4096]) expect(read(Buffer.from(text), 'text/html', step)).toBe(text)
})

it('leaves a page that only mentions an encoding in its text alone', () => {
  expect(read(Buffer.from('<p>meta charset=windows-1251</p>Привет'), 'text/html')).toMatch(/Привет$/)
})

it('decodes the body of a response by its own headers', async () => {
  const response = new Response(privet1251, { headers: { 'content-type': 'text/html; charset=Windows-1251' } })
  expect(await readCapped(response, 1024)).toEqual({ text: 'Привет', truncated: false })
})
