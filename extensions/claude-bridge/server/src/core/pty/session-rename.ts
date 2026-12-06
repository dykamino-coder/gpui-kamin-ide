// Cross-engine /rename handling.
//
// Claude CLI supports bare `/rename` natively (auto-generates a title and writes
// custom-title to JSONL). Antigravity CLI requires an explicit argument
// (`Error: Please provide a new name for the conversation.`), and Codex
// app-server has no `/rename` slash command at all. This module parses `/rename`,
// derives a clean title from the conversation when none is provided, and lets
// each engine persist and publish it consistently.

import fs from 'node:fs'
import path from 'node:path'
import type { ContentBlock, JsonlEntry } from '../../shared/jsonl-types'
import { unifiedLogPath } from '../conversation/conversation'
import { computeProjectSlug } from './jsonl-watcher'
import { sanitizeSessionTitle } from './session-title'
import type { PtySession } from './types'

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

/** Derive a concise title from JSONL entries (preferring recent user prompts,
 *  then earlier user prompts, then assistant text, avoiding `avoid` if possible). */
export function deriveTitleFromEntries(entries: readonly JsonlEntry[], avoid?: string | null): string | null {
  const userCandidates: string[] = []
  const assistantCandidates: string[] = []
  for (const entry of entries) {
    if (entry.type !== 'user' && entry.type !== 'assistant') continue
    const raw = textFromContent(entry.message?.content)
    const snippet = summarizeSnippet(raw)
    if (!snippet) continue
    if (entry.type === 'user') userCandidates.push(snippet)
    else assistantCandidates.push(snippet)
  }
  const all = [...userCandidates, ...assistantCandidates]
  if (!all.length) return null
  if (avoid) {
    const distinct = all.find((candidate) => candidate.toLowerCase() !== avoid.toLowerCase())
    if (distinct) return distinct
  }
  return all[0]!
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

/** Read a session's transcript (unified log or native projection) and derive a title. */
export function deriveSessionTitle(session: PtySession, fallbackHint?: string | null): string | null {
  const file = transcriptFileFor(session)
  if (file && fs.existsSync(file)) {
    try {
      const raw = fs.readFileSync(file, 'utf8')
      const entries: JsonlEntry[] = []
      for (const line of raw.split('\n')) {
        if (!line.trim()) continue
        try {
          entries.push(JSON.parse(line) as JsonlEntry)
        } catch {
          /* skip malformed line */
        }
      }
      const derived = deriveTitleFromEntries(entries, session.sessionTitle)
      if (derived) return derived
    } catch {
      /* best-effort */
    }
  }
  if (fallbackHint) {
    const clean = sanitizeSessionTitle(fallbackHint)
    if (clean) return clean
  }
  const dirName = session.cwd ? path.basename(session.cwd) : ''
  return sanitizeSessionTitle(dirName ? `Chat in ${dirName}` : 'Untitled chat')
}
