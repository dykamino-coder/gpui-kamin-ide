// Thread side of regex-search.ts: one pattern, one text at a time.
import { parentPort, workerData } from 'node:worker_threads'
import { findSnippets } from './search-snippets.ts'

const { pattern, context } = workerData as { pattern: RegExp; context: number }
parentPort!.on('message', (text: string) => parentPort!.postMessage(findSnippets(pattern, text, context)))
