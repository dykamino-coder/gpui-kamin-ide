import { signal } from '@preact/signals'
import type { JsonlEntryData } from '../types/jsonl'

// Shared by the transcript writer and queue reader without importing one another.
export const jsonlEntriesByTab = signal<Map<string, JsonlEntryData[]>>(new Map())
