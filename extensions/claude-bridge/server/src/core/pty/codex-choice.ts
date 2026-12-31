// The model, effort and mode chosen in a ChatGPT chat, on disk per thread.
import { readSettingFile } from '../utils/json-store'
import fs from 'node:fs'
import path from 'node:path'
import { replaceFile } from '../utils/replace-file'
import { isCollaborationMode, type CollaborationMode } from '../codex/collaboration-modes'
import { transcriptPathOf } from '../conversation/native-paths'
import { acceptedWrite } from '../utils/accepted-write'
import type { ResumeSettings } from './engine-driver'
import { lastModelEntryFromJsonlTail } from './session-resume-helpers'
import { isRecord } from '@kamin/bridge-contracts/is-record'
/** The model and effort chosen in a codex chat. codex records them in its
 *  rollout only with the next turn, so a choice made without a turn would be
 *  lost when the app-server or Bridge restarts; Bridge keeps it next to the
 *  session settings, per thread, and resumes the thread with it. */
export interface CodexChoice {
  collaborationMode?: CollaborationMode
  model?: string
  /** Bridge effort level (the selector's value). */
  effort?: string
  /** Hashes of the session instructions and the model line the thread's
   *  context holds (see sessionContextFor). */
  context?: { prompt: string; model: string }
}

/** The thread's saved choices; every thread Bridge starts has one (its own record). */
export function choiceFile(settingsDir: string, threadId: string): string {
  return path.join(settingsDir, `codex-choice-${threadId.replace(/[^\w.-]/g, '_')}.json`)
}

const nonempty = (value: unknown) => typeof value === 'string' && !!value.trim()
const fields: Record<string, (value: unknown) => boolean> = {
  collaborationMode: isCollaborationMode,
  model: nonempty,
  effort: nonempty,
  nativeEffort: (v) => typeof v === 'boolean',
  context: isContextRecord,
}

function usable([name, value]: [string, unknown]): boolean {
  return !Object.hasOwn(fields, name) || fields[name]!(value)
}

function validChoice(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && Object.entries(value).every(usable)
}

export function loadCodexChoice(settingsDir: string, threadId: string): CodexChoice | null {
  const raw = readSettingFile(choiceFile(settingsDir, threadId), validChoice, (value) =>
    isRecord(value) ? Object.fromEntries(Object.entries(value).filter(usable)) : undefined,
  )
  if (!raw) return null
  return {
    ...(isCollaborationMode(raw.collaborationMode) ? { collaborationMode: raw.collaborationMode } : {}),
    ...(typeof raw.model === 'string' && raw.model ? { model: raw.model } : {}),
    ...(typeof raw.effort === 'string' && raw.effort
      ? { effort: raw.effort === 'max' && raw.nativeEffort !== true ? 'xhigh' : raw.effort }
      : {}),
    ...(isContextRecord(raw.context) ? { context: raw.context } : {}),
  }
}

/** What the thread goes on with: the choices made in the chat, else the model of its last answer. */
export function codexResumeSettings(settingsDir: string, threadId: string): ResumeSettings {
  const { model, effort } = loadCodexChoice(settingsDir, threadId) ?? {}
  return {
    model: model ?? lastModelEntryFromJsonlTail(transcriptPathOf(settingsDir, threadId), 'codex')?.model,
    effort,
  }
}

// Coalesce failed patches per thread. Each retry reads the latest file, so
// saving a context hash cannot revert a model picked while the RPC was in flight.
const pending = new Map<string, CodexChoice>()
export function patchCodexChoice(settingsDir: string, threadId: string, change: CodexChoice): void {
  const file = choiceFile(settingsDir, threadId)
  const patch = { ...pending.get(file), ...change }
  pending.set(file, patch)
  void acceptedWrite(
    file,
    () => {
      const choice = { ...loadCodexChoice(settingsDir, threadId), ...patch }
      storeChoice(file, choice)
      pending.delete(file)
    },
    () => pending.delete(file),
  )
}

export function writeCodexChoice(settingsDir: string, threadId: string, choice: CodexChoice): void {
  const file = choiceFile(settingsDir, threadId)
  pending.delete(file)
  void acceptedWrite(file, () => {
    fs.mkdirSync(settingsDir, { recursive: true })
    storeChoice(file, choice)
  })
}

function storeChoice(file: string, choice: CodexChoice): void {
  replaceFile(file, JSON.stringify({ ...choice, ...(choice.effort === 'max' ? { nativeEffort: true } : {}) }))
}

function isContextRecord(value: unknown): value is { prompt: string; model: string } {
  const v = value as { prompt?: unknown; model?: unknown } | null
  return Boolean(v) && typeof v?.prompt === 'string' && typeof v?.model === 'string'
}
