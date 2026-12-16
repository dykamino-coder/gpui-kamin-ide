import { utf8Length } from '../session/mcp-results.js'

// Where a tab keeps its transcript copy and its downloads: the host's storage.
// The mirror, its readers and the download write through this port; the Node
// storage (`@kamin/bridge-client/node`) installs itself on import. Nothing in
// the host modules touches a file system of its own.

/** An open file read at positions (a Node FileHandle fits). */
export interface StoredFile {
  stat(): Promise<{ size: number; isFile(): boolean }>
  read(buffer: Uint8Array, offset: number, length: number, position: number): Promise<{ bytesRead: number }>
  close(): Promise<void>
}

/** A byte sink written in order (a Node WriteStream fits). */
export interface FileSink {
  write(chunk: string | Uint8Array, done?: (error?: Error | null) => void): boolean
  end(chunk?: string | Uint8Array | (() => void), done?: () => void): unknown
  destroy(): unknown
  on(event: 'error' | 'drain' | 'close', listener: (error: Error) => void): unknown
  once(event: 'error' | 'drain' | 'close' | 'open', listener: (error: Error) => void): unknown
}

/** A download written beside its target and moved over it once complete. */
export interface DownloadFile {
  readonly stream: FileSink
  /** Renames the finished file over the target, or removes it on error or a short write. */
  finish(expected: number, error?: string): Promise<{ error?: string }>
}

export interface TranscriptStorage {
  /** Where transcript copies are kept; none: no local copy. */
  cacheDirectory(): string | undefined
  join(...parts: string[]): string
  basename(file: string): string
  makeDirectory(dir: string): void
  /** Rejects with `code: 'ENOENT'` when there is no such file. */
  open(file: string): Promise<StoredFile>
  readText(file: string): Promise<string>
  writeText(file: string, text: string): Promise<void>
  appendText(file: string, text: string): Promise<void>
  rename(from: string, to: string): Promise<void>
  remove(file: string): Promise<void>
  size(file: string): Promise<number>
  appendSink(file: string): FileSink
  download(target: string): DownloadFile
  randomId(): string
  /** UTF-8 length of a text (native where the host has it: a mirror counts every live line). */
  byteLength(text: string): number
}

let installed: TranscriptStorage | undefined

/** The host's storage for every transcript mirror and download of this process. */
export function useTranscriptStorage(storage: TranscriptStorage): void {
  installed = storage
}

export function transcriptStorage(): TranscriptStorage {
  if (!installed) throw new Error('No transcript storage: import @kamin/bridge-client/node or call useTranscriptStorage()')
  return installed
}

/** UTF-8 length of a text: the installed storage's native count, else a portable one. */
export function byteLength(text: string): number {
  return installed ? installed.byteLength(text) : utf8Length(text)
}

const decoder = new TextDecoder()
/** UTF-8 text of a byte range. */
export function utf8Text(bytes: Uint8Array, start = 0, end = bytes.length): string {
  return decoder.decode(bytes.subarray(start, end))
}
