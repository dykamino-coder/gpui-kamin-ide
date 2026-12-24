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
import type { ContentBlock, JsonlEntry } from '@kamin/bridge-contracts/jsonl-types'
import { unifiedLogPath } from '../conversation/conversation-ref'
import { computeProjectSlug } from '../conversation/native-paths'
import { promptTitle, sanitizeSessionTitle, titleSnippet } from './session-title'
import type { PtySession } from '../types/pty'
import { restoreMessageFileEntry } from './message-file'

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

/** Derive a concise title from JSONL entries read from the journal's start:
 *  the user's first prompt (session-title.ts promptTitle, the rule the live
 *  title follows). A bare /rename passes the current title as `avoid`: the
 *  next prompt then names the chat. Only a chat without a prompt falls back to
 *  recent assistant text. */
export function deriveTitleFromEntries(entries: readonly JsonlEntry[], avoid?: string | null): string | null {
  return titleFromEntries(entries, avoid)?.title ?? null
}

/** The derived title and whether it is a user prompt (rank `prompt`) or
 *  assistant text (rank `fallback`). */
function titleFromEntries(
  entries: readonly JsonlEntry[],
  avoid?: string | null,
): { title: string; source: 'prompt' | 'fallback' } | null {
  const prompts: string[] = []
  const assistantCandidates: string[] = []
  for (const entry of entries) {
    if (entry.type === 'user') {
      const prompt = promptTitle(entry)
      if (prompt) prompts.push(prompt)
      continue
    }
    if (entry.type !== 'assistant' || entry.isSidechain) continue
    const snippet = titleSnippet(textFromContent(entry.message?.content))
    if (snippet) assistantCandidates.push(snippet)
  }
  const all = [...prompts, ...assistantCandidates.reverse()]
  if (!all.length) return null
  const at = avoid ? all.findIndex((candidate) => candidate.toLowerCase() !== avoid.toLowerCase()) : -1
  const index = Math.max(at, 0)
  return { title: all[index]!, source: index < prompts.length ? 'prompt' : 'fallback' }
}

function parseEntries(raw: string, root?: string): JsonlEntry[] {
  const entries: JsonlEntry[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      entries.push(restoreMessageFileEntry(JSON.parse(line) as JsonlEntry, root))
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

/** A resumed session knows its native id before the watcher declares it. */
function transcriptFileFor(session: PtySession, nativeId?: string | null): string | null {
  if (session.conversation) return unifiedLogPath(session.conversation)
  const id = session.cliConversationId || nativeId
  if (!id || !session.settingsDir) return null
  return path.join(session.settingsDir, 'projects', computeProjectSlug(session.settingsDir), `${id}.jsonl`)
}

/** The title the start of a session's transcript gives (its first 64 KB, where
 *  the first prompt is) with its source, or null when there is no transcript or
 *  nothing to name. */
export async function transcriptTitleAsync(
  session: PtySession,
  nativeId?: string | null,
): Promise<{ title: string; source: 'prompt' | 'fallback' } | null> {
  const file = transcriptFileFor(session, nativeId)
  if (!file) return null
  let fh: fsp.FileHandle | undefined
  try {
    fh = await fsp.open(file, 'r')
    const { size } = await fh.stat()
    if (size === 0) return null
    const len = Math.min(size, MAX_TRANSCRIPT_SCAN_BYTES)
    const buf = Buffer.allocUnsafe(len)
    await fh.read(buf, 0, len, 0)
    return titleFromEntries(
      parseEntries(buf.toString('utf8'), session.conversation?.dir ?? session.settingsDir),
      session.sessionTitle,
    )
  } catch {
    return null /* best-effort */
  } finally {
    await fh?.close().catch(() => {})
  }
}

/** Asynchronously read up to the first 64 KB of a session's transcript (the
 *  first prompt is at its start) and derive a title. */
export async function deriveSessionTitleAsync(
  session: PtySession,
  fallbackHint?: string | null,
): Promise<string | null> {
  return (await transcriptTitleAsync(session))?.title ?? fallbackTitle(session, fallbackHint)
}

/** Bounded synchronous variant (reads at most the first 64 KB) for sync submit paths. */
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
        fs.readSync(fd, buf, 0, len, 0)
        const entries = parseEntries(buf.toString('utf8'), session.conversation?.dir ?? session.settingsDir)
        const derived = deriveTitleFromEntries(entries, session.sessionTitle)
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
