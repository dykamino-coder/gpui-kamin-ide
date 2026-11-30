// Which engine wrote a Bridge transcript. A non-Claude chat's transcript is
// Bridge's normalized projection, every line marked with its engine (e.g.
// `engine: "codex"`); Claude CLI lines carry no such field. Dependency-free so
// resume helpers can ask cheaply.
import fs from 'fs'
import type { AgentEngineId } from '../../shared/agent-events'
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
      // A first line longer than the read is cut: look for the marker in it.
      marked = /"engine"\s*:\s*"([^"]*)"/.exec(first)?.[1]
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
