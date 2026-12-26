// A chat that ran on ChatGPT and lost its list of engines opens on its shared
// log as a Claude chat. Earlier ChatGPT rows there keep a picture as a `data:`
// URL, and Claude's API then refuses every request of the chat. Before Claude
// starts, such pictures are rewritten in place of the row, in the form the CLI
// writes; every other byte of the log stays. The bytes of the picture do not
// change, so no backup is kept.
import fsp from 'node:fs/promises'
import type { JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { infoLog, warnLog } from '../logging'
import { claudeContent } from './claude-content'
import { readJsonlLines } from './jsonl-lines'
import { BoundedMap } from '../utils/bounded-map'
import { LongWork } from '../utils/long-work'

/** As JSON.stringify writes it. Inside a string value its quotes are escaped. */
const DATA_URL = Buffer.from('"url":"data:')
/** Each read costs a wait for the other jobs' turn. */
const CHUNK = 4 * 1024 * 1024

/** Logs seen without such a picture: one opening asks twice. */
const clean = new BoundedMap<string, string>(256)

/** Where the first such picture is, reading raw bytes: most logs have none. */
async function firstDataUrl(file: fsp.FileHandle, size: number): Promise<number> {
  const buf = Buffer.allocUnsafe(Math.min(CHUNK, size))
  const work = new LongWork()
  for (let pos = 0; pos < size;) {
    const { bytesRead } = await file.read(buf, 0, buf.length, pos)
    const at = buf.subarray(0, bytesRead).indexOf(DATA_URL)
    if (at >= 0) return pos + at
    if (bytesRead < DATA_URL.length || pos + bytesRead >= size) return -1
    // The marker may straddle two reads.
    pos += bytesRead - DATA_URL.length + 1
    if (work.over()) await work.pause()
  }
  return -1
}

async function copyRange(from: fsp.FileHandle, to: fsp.FileHandle, start: number, end: number): Promise<void> {
  const buf = Buffer.allocUnsafe(Math.max(1, Math.min(CHUNK, end - start)))
  for (let pos = start; pos < end;) {
    const { bytesRead } = await from.read(buf, 0, Math.min(buf.length, end - pos), pos)
    if (!bytesRead) throw new Error('the transcript became shorter')
    await to.writeFile(buf.subarray(0, bytesRead))
    pos += bytesRead
  }
}

/** The row with its pictures as Claude takes them, or undefined to keep it as it is. */
function convertedRow(text: string): string | undefined {
  if (!text.includes(DATA_URL.toString())) return undefined
  let row: JsonlEntry
  try {
    row = JSON.parse(text) as JsonlEntry
  } catch {
    return undefined // a torn row is the resume repair's
  }
  if (!Array.isArray(row?.message?.content)) return undefined
  const out = JSON.stringify({ ...row, message: { ...row.message, content: claudeContent(row.message.content) } })
  return out === text ? undefined : out
}

/** Rewrites the log's `data:` pictures for Claude. False when nothing changed. */
export async function convertDataUrlImages(file: string): Promise<boolean> {
  const staged = `${file}.images-tmp`
  try {
    const source = await fsp.open(file, 'r')
    let rows = 0
    try {
      const seen = await source.stat()
      const state = `${seen.ino}:${seen.size}:${seen.mtimeMs}`
      if (clean.get(file) === state) return false
      if ((await firstDataUrl(source, seen.size)) < 0) {
        clean.set(file, state)
        return false
      }
      const target = await fsp.open(staged, 'w', seen.mode)
      try {
        let copied = 0
        for await (const line of readJsonlLines(file, { end: seen.size })) {
          const converted = convertedRow(line.text)
          if (converted === undefined) continue
          await copyRange(source, target, copied, line.start)
          await target.writeFile(converted + (line.terminated ? '\n' : ''))
          copied = line.end
          rows++
        }
        await copyRange(source, target, copied, seen.size)
        await target.datasync()
      } finally {
        await target.close()
      }
      // Another writer appended meanwhile: its rows must not be lost.
      const now = await fsp.stat(file)
      if (now.size !== seen.size || now.mtimeMs !== seen.mtimeMs) rows = 0
    } finally {
      await source.close()
    }
    if (rows) await fsp.rename(staged, file)
    else await fsp.rm(staged, { force: true })
    if (rows) infoLog('Resume: pictures of ChatGPT rows rewritten for Claude', { file, rows })
    return rows > 0
  } catch (error) {
    await fsp.rm(staged, { force: true }).catch(() => undefined)
    warnLog('Resume: pictures of ChatGPT rows not rewritten', { file, error: String(error) })
    return false
  }
}
