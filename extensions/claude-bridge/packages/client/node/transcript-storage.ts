// The transcript storage of a Node host: files on the local disk.
import { randomUUID } from 'node:crypto'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { TranscriptStorage } from '../host/transcript-storage.js'
import { TranscriptFile } from './transcript-file.js'

export const nodeTranscriptStorage: TranscriptStorage = {
  cacheDirectory: () => process.env.KAMIN_CACHE_DIR,
  join: (...parts) => path.join(...parts),
  basename: (file) => path.basename(file),
  makeDirectory: (dir) => void fs.mkdirSync(dir, { recursive: true }),
  open: (file) => fsp.open(file, 'r'),
  readText: (file) => fsp.readFile(file, 'utf8'),
  writeText: (file, text) => fsp.writeFile(file, text, 'utf8'),
  appendText: (file, text) => fsp.appendFile(file, text, 'utf8'),
  rename: (from, to) => fsp.rename(from, to),
  remove: (file) => fsp.rm(file, { force: true }),
  size: async (file) => (await fsp.stat(file)).size,
  appendSink: (file) => fs.createWriteStream(file, { flags: 'a' }),
  download: (target) => new TranscriptFile(target),
  randomId: () => randomUUID(),
  byteLength: (text) => Buffer.byteLength(text),
}