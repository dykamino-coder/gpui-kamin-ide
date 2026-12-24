import { signal } from '@preact/signals'
import type { JsonlEntryData } from '../types/jsonl'

// Shared by the transcript writer and queue reader without importing one another.
export const jsonlEntriesByTab = signal<Map<string, JsonlEntryData[]>>(new Map())

// The page's own store, readable from outside (DevTools, browser tests). It is
// computed on each read: nothing here keeps a closed chat's rows in memory.
if (typeof window !== 'undefined') {
  Object.defineProperty(window, '__jsonlEntries', {
    configurable: true,
    get: () => Object.fromEntries(jsonlEntriesByTab.peek()),
  })
}
