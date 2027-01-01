// Why a transfer failed, in words a person can act on.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { errorText } from '@kamin/bridge-contracts/error-text'

const short = (file: string): string => {
  const home = os.homedir()
  return file.startsWith(home + path.sep) ? `~${file.slice(home.length).replaceAll('\\', '/')}` : file
}

/** The file that lies where `file` needs a folder. */
function inTheWay(file: string): string | undefined {
  for (let at = file; ; at = path.dirname(at)) {
    const there = fs.statSync(at, { throwIfNoEntry: false })
    if (there) return there.isDirectory() ? undefined : at
    if (at === path.dirname(at)) return undefined
  }
}

const blocking = (file: string): string | undefined => {
  try { return inTheWay(file) } catch {
    // Not every system looks past a file in the middle of a path.
    return path.dirname(file) === file ? undefined : blocking(path.dirname(file))
  }
}

const REASONS: Record<string, (file: string) => string> = {
  ENOENT: file => `${file} is no longer there.`,
  EACCES: file => `KBridge has no access to ${file}.`,
  EPERM: file => `KBridge has no access to ${file}.`,
  EROFS: file => `${file} is on a disk that takes no changes.`,
  EBUSY: file => `${file} is in use by another program.`,
  EISDIR: file => `${file} is a folder, a file is needed.`,
}

/** For a call that failed as a whole: its caller gets one text. */
export const inWords = (error: unknown): Error => {
  const { error: reason, detail } = explain(error)
  return new Error(detail ? `${reason} ${detail}` : reason, { cause: error })
}

export function explain(error: unknown): { error: string; detail?: string } {
  const text = errorText(error)
  const { code = '', path: file } = Object(error) as NodeJS.ErrnoException
  if (code === 'ENOSPC') return { error: 'The disk is full.', detail: text }
  if (!file) return { error: text }
  const wall = ['EEXIST', 'ENOTDIR', 'ENOENT'].includes(code) ? blocking(file) : undefined
  if (wall) return { error: `${short(wall)} is a file, a folder is needed.`, detail: text }
  const reason = REASONS[code]?.(short(file))
  return reason ? { error: reason, detail: text } : { error: text }
}
