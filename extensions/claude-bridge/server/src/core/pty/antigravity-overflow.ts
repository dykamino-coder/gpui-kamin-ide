// agy keeps a large tool result out of the model's context: it writes the
// result to a file in its own app dir and gives the model "The output was large
// and was saved to: file:///…" (agy 1.5.x, seen on the stand 15.12). The model
// then reads that file with the native `read_file`, which Bridge's pre-tool gate
// denies like any native file access, so the model ran the tool again.
//
// The file holds a result this conversation already received. The path the
// gate allows is the one agy's own tool step of this conversation named (its
// journal row, never model text), and only while it is a regular file inside
// this conversation's folder <appDir>/brain/<id> (where agy keeps the step
// artifacts): another conversation's file, agy's account and settings, a
// symlink out of the folder or any other path stays denied.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// agy's notice is the whole step content; a tool's own text cannot start a later line as one.
const SAVED = /^The output was large and was saved to: (file:\/\/\/\S+)/
const PER_CONVERSATION = 16
const CONVERSATIONS = 64

// Conversation id → overflow files its tool steps named, newest last.
const named = new Map<string, string[]>()

/** A finished tool step of `conversation` returned `result`: remember the file it was saved to. */
export function noteToolOverflow(conversation: string, result: string): void {
  const uri = SAVED.exec(result)?.[1]
  if (!uri) return
  let file: string
  try {
    file = path.resolve(fileURLToPath(uri))
  } catch {
    return
  }
  const files = (named.get(conversation) ?? []).filter((known) => known !== file)
  named.delete(conversation)
  named.set(conversation, [...files, file].slice(-PER_CONVERSATION))
  for (const oldest of named.keys()) {
    if (named.size <= CONVERSATIONS) break
    named.delete(oldest)
  }
}

function local(file: unknown): string | undefined {
  if (typeof file !== 'string' || !file) return undefined
  try {
    const resolved = file.startsWith('file://') ? fileURLToPath(file) : file
    return path.isAbsolute(resolved) ? path.resolve(resolved) : undefined
  } catch {
    return undefined
  }
}

/** Whether `file` is an overflow file a tool step of `conversation` named,
 *  still a regular file inside the conversation's folder `root`. */
export function ownsToolOverflow(conversation: string, root: string, file: unknown): boolean {
  const wanted = local(file)
  if (!wanted || !named.get(conversation)?.includes(wanted)) return false
  try {
    const base = fs.realpathSync(root)
    const real = fs.realpathSync(wanted)
    const relative = path.relative(base, real)
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) return false
    return fs.lstatSync(wanted).isFile()
  } catch {
    return false
  }
}
