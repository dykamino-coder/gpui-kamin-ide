// Cross-engine /rename handling.
//
// Claude CLI supports bare `/rename` natively (auto-generates a title and writes
// custom-title to JSONL). Antigravity CLI requires an explicit argument
// (`Error: Please provide a new name for the conversation.`), and Codex
// app-server has no `/rename` slash command at all. This module parses `/rename`,
// derives a clean title from the conversation when none is provided, and lets
// each engine persist and publish it consistently.

import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { unifiedLogPath } from '../conversation/conversation'
import { computeProjectSlug } from '../conversation/native-paths'
import { sanitizeSessionTitle } from './session-title'
import { isMainChatUserEntry } from '../../shared/transcript-roles'
import type { PtySession } from '../types/pty'

/** Bound transcript reads so title derivation never loads multi-MB logs into memory. */
const MAX_TRANSCRIPT_SCAN_BYTES = 64 * 1024

export interface ParsedRename {
  /** Trimmed name argument, or empty string for bare `/rename`. */
  name: string
}

/** Match `/rename` (bare) or `/rename <title>`. */
export function parseRenameCommand(text: string): ParsedRename | null {
  const match = /^\s*\/rename(?:\s+(.*))?$/s.exec(text)
  if (!match) return null
  return { name: (match[1] ?? '').trim() }
}

function textFromContent(content: string | ContentBlock[] | undefined): string {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  return content
    .filter((b): b is Extract<ContentBlock, { type: 'text' }> => b.type === 'text' && typeof b.text === 'string')
    .map((b) => b.text)
    .join(' ')
}

function stripNoise(text: string): string {
  return text
    .replace(/<bridge_session_context>[\s\S]*?<\/bridge_session_context>/g, ' ')
    .replace(/<system-reminder>[\s\S]*?<\/system-reminder>/g, ' ')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/https?:\/\/\S+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

function summarizeSnippet(raw: string): string | null {
  const cleaned = stripNoise(raw)
  if (!cleaned || cleaned.startsWith('/')) return null
  // Take the first sentence or clause, bounded to ~60 chars on a word boundary.
  const firstLine = cleaned.split(/[\r\n.!?]+/)[0]?.trim() ?? cleaned
  const words = firstLine.split(/\s+/).filter(Boolean)
  if (!words.length) return null
  let out = ''
  for (const word of words) {
    const next = out ? `${out} ${word}` : word
    if (next.length > 60 && out) break
    out = next
    if (out.length >= 48) break
  }
  return sanitizeSessionTitle(out)
}

/** Derive a concise title from JSONL entries (preferring the most recent user
 *  prompt, then earlier user prompts, then recent assistant text, avoiding
 *  `avoid` when another candidate exists). */
export function deriveTitleFromEntries(entries: readonly JsonlEntry[], avoid?: string | null): string | null {
  const userCandidates: string[] = []
  const assistantCandidates: string[] = []
  for (const entry of entries) {
    // Only the user's own words name the chat: a teammate's report is not a topic.
    if (entry.type === 'user' ? !isMainChatUserEntry(entry) : entry.type !== 'assistant' || entry.isSidechain) continue
    const raw = textFromContent(entry.message?.content)
    const snippet = summarizeSnippet(raw)
    if (!snippet) continue
    if (entry.type === 'user') userCandidates.push(snippet)
    else assistantCandidates.push(snippet)
  }
  const all = [...userCandidates.reverse(), ...assistantCandidates.reverse()]
  if (!all.length) return null
  if (avoid) {
    const distinct = all.find((candidate) => candidate.toLowerCase() !== avoid.toLowerCase())
    if (distinct) return distinct
  }
  return all[0]!
}

function parseEntries(raw: string): JsonlEntry[] {
  const entries: JsonlEntry[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      entries.push(JSON.parse(line) as JsonlEntry)
    } catch {
      /* skip malformed or truncated leading line */
    }
  }
  return entries
}

function fallbackTitle(session: PtySession, fallbackHint?: string | null): string | null {
  if (fallbackHint) {
    const clean = sanitizeSessionTitle(fallbackHint)
    if (clean) return clean
  }
  const dirName = session.cwd ? path.basename(session.cwd) : ''
  return sanitizeSessionTitle(dirName ? `Chat in ${dirName}` : 'Untitled chat')
}

function transcriptFileFor(session: PtySession): string | null {
  if (session.conversation) return unifiedLogPath(session.conversation)
  if (!session.cliConversationId || !session.settingsDir) return null
  return path.join(
    session.settingsDir,
    'projects',
    computeProjectSlug(session.settingsDir),
    `${session.cliConversationId}.jsonl`,
  )
}

/** Asynchronously read up to the last 64 KB of a session's transcript and derive a title. */
export async function deriveSessionTitleAsync(
  session: PtySession,
  fallbackHint?: string | null,
): Promise<string | null> {
  const file = transcriptFileFor(session)
  if (file) {
    let fh: fsp.FileHandle | undefined
    try {
      fh = await fsp.open(file, 'r')
      const { size } = await fh.stat()
      if (size > 0) {
        const len = Math.min(size, MAX_TRANSCRIPT_SCAN_BYTES)
        const buf = Buffer.allocUnsafe(len)
        await fh.read(buf, 0, len, size - len)
        const derived = deriveTitleFromEntries(parseEntries(buf.toString('utf8')), session.sessionTitle)
        if (derived) return derived
      }
    } catch {
      /* best-effort */
    } finally {
      await fh?.close().catch(() => {})
    }
  }
  return fallbackTitle(session, fallbackHint)
}

/** Bounded synchronous variant (reads at most the last 64 KB) for sync submit paths. */
export function deriveSessionTitle(session: PtySession, fallbackHint?: string | null): string | null {
  const file = transcriptFileFor(session)
  if (file && fs.existsSync(file)) {
    let fd: number | undefined
    try {
      fd = fs.openSync(file, 'r')
      const { size } = fs.fstatSync(fd)
      if (size > 0) {
        const len = Math.min(size, MAX_TRANSCRIPT_SCAN_BYTES)
        const buf = Buffer.allocUnsafe(len)
        fs.readSync(fd, buf, 0, len, size - len)
        const derived = deriveTitleFromEntries(parseEntries(buf.toString('utf8')), session.sessionTitle)
        if (derived) return derived
      }
    } catch {
      /* best-effort */
    } finally {
      if (fd !== undefined) {
        try {
          fs.closeSync(fd)
        } catch {}
      }
    }
  }
  return fallbackTitle(session, fallbackHint)
}
