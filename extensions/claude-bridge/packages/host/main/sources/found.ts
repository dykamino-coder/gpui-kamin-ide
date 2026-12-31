import type { SourceItem, SourceList } from '@kamin/bridge-contracts/extension-source'
import { presentOr } from '../components/folders'
import { explain } from './failure'
import type { Taken } from './ledger'
import type { SourcePaths } from './moved-paths'

/** Changes that survive a failed item, and non-fatal housekeeping notes. */
export interface CopyReport {
  step(part: number): void
  kept: Set<string>
  warn(message: string): void
}

/** One thing of another program, with the fingerprints of it there and here. */
export interface Found extends Omit<SourceItem, 'key' | 'state' | 'error'> {
  /** Its name in the source, unique among its kind. */
  id: string
  /** Additional selection evidence, never sent with the list. */
  proof?: string
  theirs: string
  /** Missing: Bridge has none. */
  ours?: string
  /** The id it was brought under before, when the source gave it another. */
  was?: string
  /** Returns the fingerprint of the published copy. */
  take(report: CopyReport): string | Promise<string>
}

export interface Context {
  /** A fingerprint that tells nothing about a short secret. */
  mark(value: unknown): string
  /** What was kept of the last transfer of every item, by its key. */
  taken: Record<string, Taken>
  /** Paths into the folders of the source. */
  paths: SourcePaths
}

/** Tells of one thing that cannot be read. Everything else is found all the same. */
export type Failed = (file: string, error: unknown) => void

export function failures(): { unreadable: SourceList['unreadable']; failed: Failed; read(file: string, how: (file: string) => Json): Json } {
  const unreadable: SourceList['unreadable'] = []
  const failed: Failed = (file, error) => { unreadable.push({ file, error: explain(error).error }) }
  return {
    unreadable, failed,
    read(file, how) {
      try { return how(file) } catch (error) { failed(file, error); return {} }
    },
  }
}

/** What a folder holds: nothing when there is no such folder. */
export const held = <T>(read: Promise<T[]>, folder: string, failed: Failed): Promise<T[]> =>
  presentOr(read, []).catch((error) => { failed(folder, error); return [] })

export type Json = Record<string, unknown>
export const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)
export const objectOf = (value: unknown): Json => isObject(value) ? value : {}

/** `__proto__` is a possible name: define, never assign. */
export const put = (target: Json, name: string, value: unknown): void => {
  Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true })
}
export const field = (source: Json, name: string): unknown => Object.hasOwn(source, name) ? source[name] : undefined

/** A local edit after the directory scan must survive the final write too. */
export class ChangedCopy extends Error {
  constructor() { super('The source or local copy changed. Review it and select it again.') }
}
export function assertCopy(mark: Context['mark'], before: unknown, now: unknown): void {
  if ((before === undefined) !== (now === undefined) || mark([before]) !== mark([now])) throw new ChangedCopy()
}
