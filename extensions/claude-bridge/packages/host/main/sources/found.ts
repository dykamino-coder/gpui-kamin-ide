import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import type { Taken } from './ledger'
import type { SourcePaths } from './moved-paths'

/** One thing of another program, with the fingerprints of it there and here. */
export interface Found extends Omit<SourceItem, 'key' | 'state' | 'error'> {
  /** Its name in the source, unique among its kind. */
  id: string
  theirs: string
  /** Missing: Bridge has none. */
  ours?: string
  /** The id it was brought under before, when the source gave it another. */
  was?: string
  /** Brings it, in place of Bridge's own. Returns the fingerprint of what is here now. */
  take(): string | Promise<string>
}

export interface Context {
  /** A fingerprint that tells nothing about a short secret. */
  mark(value: unknown): string
  /** What was kept of the last transfer of every item, by its key. */
  taken: Record<string, Taken>
  /** Paths into the folders of the source. */
  paths: SourcePaths
}

export type Json = Record<string, unknown>
export const isObject = (value: unknown): value is Json => !!value && typeof value === 'object' && !Array.isArray(value)
export const objectOf = (value: unknown): Json => isObject(value) ? value : {}

/** `__proto__` is a possible name: define, never assign. */
export const put = (target: Json, name: string, value: unknown): void => {
  Object.defineProperty(target, name, { value, enumerable: true, configurable: true, writable: true })
}
export const field = (source: Json, name: string): unknown => Object.hasOwn(source, name) ? source[name] : undefined
