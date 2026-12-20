// Which engine wrote a Bridge transcript. A non-Claude chat's transcript is
// Bridge's normalized projection, every line marked with its engine (e.g.
// `engine: "codex"`); Claude CLI lines carry no such field. Dependency-free so
// resume helpers can ask cheaply.
import fs from 'fs'
import type { AgentEngineId } from '@kamin/bridge-contracts/agent-events'
import { LEGACY_AGENT_ENGINE, parseEngineId } from '../engine/engines'

/** `{ unknown }`: marked with an engine this server does not run; null: no line. */
export type TranscriptEngine = AgentEngineId | { unknown: string } | null

export function transcriptEngine(file: string): TranscriptEngine {
  let fd: number | undefined
  try {
    fd = fs.openSync(file, 'r')
    const buf = Buffer.alloc(64 * 1024)
    const n = fs.readSync(fd, buf, 0, buf.length, 0)
    const first = buf
      .subarray(0, n)
      .toString('utf8')
      .split('\n')
      .find((l) => l.trim())
    if (!first) return null
    let marked: unknown
    try {
      marked = (JSON.parse(first) as { engine?: unknown }).engine
    } catch {
      // A first line longer than the read is cut: look for the marker among
      // its top-level keys (a projection writes it before its message).
      marked = topLevelString(first, 'engine')
    }
    const parsed = parseEngineId(marked)
    if (parsed.kind === 'known') return parsed.engine
    return parsed.kind === 'absent' ? LEGACY_AGENT_ENGINE : { unknown: parsed.value }
  } catch {
    return null
  } finally {
    if (fd !== undefined) fs.closeSync(fd)
  }
}

/** A string value of a top-level key of a JSON object whose text may be cut
 *  short; undefined when the key is not among the keys read. Nested objects
 *  (a Claude tool input with its own `engine` key) are skipped, never read. */
export function topLevelString(text: string, key: string): string | undefined {
  let depth = 0
  let i = 0
  while (i < text.length) {
    const c = text[i]!
    if (c === '"') {
      const end = stringEnd(text, i)
      if (end < 0) return undefined
      if (depth === 1) {
        let j = end + 1
        while (j < text.length && /\s/.test(text[j]!)) j++
        if (text[j] === ':') {
          const name = text.slice(i + 1, end)
          j++
          while (j < text.length && /\s/.test(text[j]!)) j++
          if (name === key) {
            if (text[j] !== '"') return undefined
            const valueEnd = stringEnd(text, j)
            if (valueEnd < 0) return undefined
            try {
              return JSON.parse(text.slice(j, valueEnd + 1)) as string
            } catch {
              return undefined
            }
          }
          i = j
          continue
        }
      }
      i = end + 1
      continue
    }
    if (c === '{' || c === '[') depth++
    else if (c === '}' || c === ']') depth--
    i++
  }
  return undefined
}

/** Index of the quote that closes the string opening at `start`; -1 if cut. */
function stringEnd(text: string, start: number): number {
  for (let i = start + 1; i < text.length; i++) {
    if (text[i] === '\\') i++
    else if (text[i] === '"') return i
  }
  return -1
}
