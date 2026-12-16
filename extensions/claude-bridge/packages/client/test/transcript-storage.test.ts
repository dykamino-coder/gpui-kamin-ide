// The transcript mirror and its readers keep a copy through the host's storage
// port only: here the storage is a map in memory, with no file system at all.
import { afterEach, describe, expect, it } from 'vitest'
import { TranscriptMirror } from '../host/transcript-mirror'
import { useTranscriptStorage, type FileSink, type StoredFile, type TranscriptStorage } from '../host/transcript-storage'
import { nodeTranscriptStorage } from '../node'

function memoryStorage(): { storage: TranscriptStorage; files: Map<string, Uint8Array> } {
  const files = new Map<string, Uint8Array>()
  const enc = new TextEncoder()
  const dec = new TextDecoder()
  const text = (f: string) => dec.decode(files.get(f) ?? new Uint8Array())
  const put = (f: string, s: string) => { files.set(f, enc.encode(s)) }
  const missing = (f: string) => Object.assign(new Error('ENOENT ' + f), { code: 'ENOENT' })
  const storage: TranscriptStorage = {
    cacheDirectory: () => 'mem',
    join: (...parts) => parts.join('/'),
    basename: (f) => f.slice(f.lastIndexOf('/') + 1),
    makeDirectory: () => {},
    open: async (f): Promise<StoredFile> => {
      const bytes = files.get(f)
      if (!bytes) throw missing(f)
      return {
        stat: async () => ({ size: bytes.length, isFile: () => true }),
        read: async (buf, offset, length, position) => {
          const part = bytes.subarray(position, position + length)
          buf.set(part, offset)
          return { bytesRead: part.length }
        },
        close: async () => {},
      }
    },
    readText: async (f) => { if (!files.has(f)) throw missing(f); return text(f) },
    writeText: async (f, s) => put(f, s),
    appendText: async (f, s) => put(f, text(f) + s),
    rename: async (from, to) => { files.set(to, files.get(from)!); files.delete(from) },
    remove: async (f) => { files.delete(f) },
    size: async (f) => { if (!files.has(f)) throw missing(f); return files.get(f)!.length },
    appendSink: (f): FileSink => ({
      write: (chunk, done) => { put(f, text(f) + (typeof chunk === 'string' ? chunk : dec.decode(chunk))); done?.(null); return true },
      end: (chunk, done) => { (typeof chunk === 'function' ? chunk : done)?.() },
      destroy: () => {},
      on: () => {},
      once: () => {},
    }),
    download: () => { throw new Error('not used') },
    randomId: () => 'id',
    byteLength: (text) => enc.encode(text).length,
  }
  return { storage, files }
}

afterEach(() => { useTranscriptStorage(nodeTranscriptStorage) })

describe('transcript storage port', () => {
  it('mirrors, reads the tail and a page above through the installed storage only', async () => {
    const { storage, files } = memoryStorage()
    useTranscriptStorage(storage)
    const mirror = new TranscriptMirror('mem/transcripts', 'conv-1')
    const rows = [0, 1, 2, 3].map((i) => ({ type: 'user', uuid: `u${i}`, _pos: i * 100, _posEnd: i * 100 + 100 }))
    await mirror.append(rows, 'h1')
    await mirror.close()
    expect(dec(files.get('mem/transcripts/conv-1.jsonl'))).toContain('"uuid":"u3"')
    const reader = new TranscriptMirror('mem/transcripts', 'conv-1')
    expect((await reader.readTail(2)).map((r) => (r as { uuid: string }).uuid)).toEqual(['u2', 'u3'])
    expect((await reader.readRange(200, 5)).map((r) => (r as { uuid: string }).uuid)).toEqual(['u0', 'u1'])
    expect(await reader.readCursor()).toMatchObject({ pos: 400, lastUuid: 'u3' })
  })
})

function dec(bytes: Uint8Array | undefined): string {
  return new TextDecoder().decode(bytes ?? new Uint8Array())
}
