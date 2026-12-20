import { hash } from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'

import { createdChild } from './antigravity-child'
import { toolArgs } from './antigravity-steps'

export function pendingImage(call: { name?: unknown; args?: unknown } | null): true | 'generator' | undefined {
  if (call?.name === 'generate_image') return true
  if (call?.name === 'invoke_subagent' && toolArgs(call.args).TypeName === 'image-generator') return 'generator'
}

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/
export type ImageJobs = { children?: string[]; renderedFiles?: string[]; finishedImages?: string[] }

// A child can stop before the parent journal receives its message. Stop the
// animation and revoke tool access immediately, keeping only the delivery ID.
export function finishImage(state: ImageJobs, id: string) {
  if (!state.children?.includes(id)) return
  state.children = state.children.filter((child) => child !== id)
  state.finishedImages = [...(state.finishedImages ?? []), id].slice(-16)
}

// A planner can inspect its image before writing the final answer. Keep the
// verified paths through those steps, until the next user request. Never
// resolve files from model text or strip unrelated links and code examples.
export function generatorText(text: string, state?: ImageJobs) {
  const files = state?.renderedFiles
  if (!files?.length || !text.includes('](') || text.includes('```') || text.includes('~~~')) return text
  const lines: string[] = []
  let changed = false
  for (const line of text.split('\n')) {
    const ref = /^(!|Saved file: |(?:File|Файл): )\[([^\]\n]*)\]\(([^)]+)\)\s*$/i.exec(line)
    if (
      ref &&
      files.includes(ref[3]!) &&
      (ref[1] === '!' || /^saved/i.test(ref[1]!) || path.basename(ref[3]!) === ref[2])
    ) {
      if (lines.at(-1) === '') lines.pop()
      changed = true
      continue
    }
    // AGY also appends " ([name.jpg](file:///...)):" to a sentence.
    const suffix = !line.includes('`') && / \(\[([^\]]{1,256})\]\(([^)]+)\)\)(?=[:.]?\s*$)/.exec(line)
    if (suffix && files.includes(suffix[2]!) && path.basename(suffix[2]!) === suffix[1]) {
      lines.push(line.slice(0, suffix.index) + line.slice(suffix.index + suffix[0].length))
      changed = true
    } else lines.push(line)
  }
  return changed ? lines.join('\n').trimEnd().replace(/:$/, '.') : text
}

export function registerGenerator(state: ImageJobs, result: string) {
  const child = createdChild(result)
  if (!child) return
  const jobs = (state.children ??= [])
  if (jobs.length < 16 && !jobs.includes(child)) jobs.push(child)
}

const MAX_JPEG_BYTES = 12 * 1024 * 1024

// A generated JPEG lives beside the conversation log, outside the normal
// artifact directory. Only the parent may re-read the exact bytes already
// delivered this turn. A saved cursor or a path in model text cannot grant it.
const delivered = new WeakMap<ImageJobs, Map<string, string>>()

export function ownsGeneratedImage(state: ImageJobs, file: unknown): boolean {
  if (typeof file !== 'string' || !state.renderedFiles?.includes(file)) return false
  const expected = delivered.get(state)?.get(file)
  if (!expected) return false
  try {
    return hash('sha256', bounded(file, MAX_JPEG_BYTES)) === expected
  } catch {
    return false
  }
}

function bounded(file: string, max: number) {
  if (fs.realpathSync(file) !== file) throw new Error()
  const stat = fs.lstatSync(file)
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > max) throw new Error()
  return fs.readFileSync(file)
}

// Only the child's native tool result supplies the URI. Its reply and the
// parent's markdown may contain arbitrary paths and are never read as files.
function generated(
  input: string,
  parent: string,
  child: string,
  paths: string[],
  digests: Map<string, string>,
): ContentBlock[] {
  const root = path.resolve(input, '../../..')
  if (!uuid.test(child) || path.basename(root) !== parent || path.basename(path.dirname(root)) !== 'brain') return []
  const log = path.join(path.dirname(root), child, '.system_generated/logs/transcript_full.jsonl')
  const rows = bounded(log, 2 * 1024 * 1024)
    .toString()
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line))
  if (rows[0]?.type !== 'SYSTEM_MESSAGE' || !rows[0].content.includes(' sender=' + parent + ' ')) return []
  const images: ContentBlock[] = []
  const seen = new Set<string>()
  for (let i = 1; i < rows.length; i++) {
    const row = rows[i],
      calls = rows[i - 1].tool_calls
    if (
      row.type !== 'GENERIC' ||
      row.status !== 'DONE' ||
      row.source !== 'MODEL' ||
      calls?.length !== 1 ||
      calls[0].name !== 'generate_image' ||
      !Array.isArray(row.media)
    )
      continue
    for (const item of row.media) {
      if (item.mime_type !== 'image/jpeg' || !item.uri?.startsWith('file:///')) continue
      const file = fileURLToPath(item.uri)
      if (
        path.dirname(file) !== root ||
        !/^[\p{L}\p{N}_-]{1,100}_\d{13}\.jpg$/u.test(path.basename(file)) ||
        seen.has(file)
      )
        continue
      const data = bounded(file, MAX_JPEG_BYTES)
      if (data[0] !== 255 || data[1] !== 216 || data[2] !== 255) continue
      seen.add(file)
      paths.push(file, item.uri)
      digests.set(file, hash('sha256', data))
      images.push({
        type: 'image',
        source: { type: 'base64', media_type: 'image/jpeg', data: data.toString('base64') },
      })
      if (images.length === 4) return images
    }
  }
  return images
}

export function generatorReply(
  state: ImageJobs,
  input: string,
  parent: string,
  text: string,
  diagnostic: (why: string) => void,
) {
  if (!state.children?.length && !state.finishedImages?.length) return []
  const msg = /<SYSTEM_MESSAGE>\n\[Message\] timestamp=\S+ sender=(\S+) priority=\S+ content=/.exec(text)
  if (!msg) return []
  const idle = msg[1] === 'system'
  const child = idle ? /^Subagent (\S+) has gone idle\./.exec(text.slice(msg.index + msg[0].length))?.[1] : msg[1]
  if (!child || !(state.children?.includes(child) || state.finishedImages?.includes(child))) return []
  let images: ContentBlock[] = []
  try {
    const paths: string[] = []
    const digests = new Map(delivered.get(state))
    images = generated(input, parent, child, paths, digests)
    if (images.length) {
      state.renderedFiles = [...(state.renderedFiles ?? []), ...paths].slice(-32)
      for (const file of digests.keys()) if (!state.renderedFiles.includes(file)) digests.delete(file)
      delivered.set(state, digests)
    }
  } catch {
    diagnostic('Image generator artifact unavailable')
  }
  if (images.length || idle) {
    state.children = state.children?.filter((id) => id !== child)
    state.finishedImages = state.finishedImages?.filter((id) => id !== child)
  }
  return images
}
