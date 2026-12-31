// Claude in Plan mode writes its plan to a file of its own on this server
// (`~/.claude/plans/<name>.md`) and ExitPlanMode reads it from there. The file
// tools of a chat run on the client, where that file does not exist, so a call
// about it is answered here. Only the file the CLI named in this very
// transcript counts, and those of its subagents.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { visitLinesBackwards } from '../conversation/log-read'
import type { PtySession } from '../types/pty'

const plansFolder = (): string =>
  path.join(process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude'), 'plans')

/** The plan file the CLI told the model about last. */
function namedPlan(transcript: string): string | undefined {
  let found: string | undefined
  visitLinesBackwards(transcript, (line) => {
    if (!line.includes('"planFilePath"')) return false
    try {
      const row = JSON.parse(line) as { type?: unknown; attachment?: { planFilePath?: unknown } }
      if (row.type === 'attachment' && typeof row.attachment?.planFilePath === 'string')
        found = row.attachment.planFilePath
    } catch {
      /* a torn line */
    }
    return found !== undefined
  })
  return found
}

function ownPlan(session: PtySession, asked: unknown) {
  if (typeof asked !== 'string') return undefined
  const file = path.resolve(asked)
  if (path.dirname(file) !== path.resolve(plansFolder()) || !file.endsWith('.md')) return undefined
  const transcript = session.jsonlWatcher?.getFilePath()
  const plan = transcript && namedPlan(transcript)
  if (!plan) return undefined
  const own = path.resolve(plan)
  if (file === own) return { file, main: true }
  return file.startsWith(`${own.slice(0, -'.md'.length)}-agent-`) ? { file, main: false } : undefined
}

const said = (text: string) => ({ content: [{ type: 'text', text }] })

function edited(
  before: string,
  { old_string: from, new_string: to, replace_all: all }: Record<string, unknown>,
): string {
  if (typeof from !== 'string' || typeof to !== 'string' || !from)
    throw new Error('old_string and new_string are required')
  const parts = before.split(from)
  if (parts.length === 1) throw new Error('old_string was not found in the plan file')
  if (parts.length > 2 && all !== true)
    throw new Error(`old_string is there ${parts.length - 1} times; make it unique or use replace_all`)
  return parts.join(to)
}

// Some versions send an empty ExitPlanMode input for a file-backed plan.
// Only display text this session itself saved, never read a path from the hook.
const written = new WeakMap<PtySession, { file: string; text: string; turn: number; stamp: string }>()

function stamp(file: string): string | undefined {
  try {
    const stat = fs.lstatSync(file, { bigint: true })
    if (stat.isFile()) return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/')
  } catch {
    /* A missing preview must not fail a successful write. */
  }
  return undefined
}

export function forgetWrittenPlan(session: PtySession): void {
  written.delete(session)
}

export function writtenPlan(session: PtySession): string | undefined {
  const saved = written.get(session)
  if (!saved || saved.turn !== session.inputCount) return undefined
  try {
    if (!ownPlan(session, saved.file)?.main) return undefined
    if (stamp(saved.file) === saved.stamp && saved.text.trim()) return saved.text
  } catch {
    /* The file is gone or no longer accessible. */
  }
  return undefined
}

function save(session: PtySession, file: string, main: boolean, text: string): void {
  if (main) forgetWrittenPlan(session)
  if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error('The plan file is a link')
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  fs.writeFileSync(file, text, { mode: 0o600 })
  if (main) {
    const saved = stamp(file)
    if (saved) written.set(session, { file, text, turn: session.inputCount, stamp: saved })
  }
}

/** The answer to a file call about the session's plan; undefined: the call is the client's. */
export function planFileCall(session: PtySession, tool: string, input: Record<string, unknown>) {
  if (tool !== 'Write' && tool !== 'Edit' && tool !== 'Read') return undefined
  const own = ownPlan(session, input.file_path)
  if (!own) return undefined
  const { file, main } = own
  if (tool === 'Write') {
    if (typeof input.content !== 'string') throw new Error('content is required')
    save(session, file, main, input.content)
    return said(`The plan was saved to ${file}`)
  }
  const before = fs.readFileSync(file, 'utf8')
  if (tool === 'Edit') {
    save(session, file, main, edited(before, input))
    return said(`The plan in ${file} was updated`)
  }
  const from = typeof input.offset === 'number' ? Math.max(1, input.offset) : 1
  const lines = before.split('\n').slice(from - 1, typeof input.limit === 'number' ? from - 1 + input.limit : undefined)
  return said(lines.map((line, i) => `${from + i}\t${line}`).join('\n'))
}
