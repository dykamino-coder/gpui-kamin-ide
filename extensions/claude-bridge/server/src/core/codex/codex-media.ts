// Pictures of a Codex chat as its journal keeps them: the picture itself, as
// Claude's and Antigravity's journals do, never a reference the page resolves.
//
// Codex names an image three ways (app-server UserInput / tool output): inline
// `data:` (written as base64, as every other journal does: Claude's API refuses
// a `data:` URL as an image address), a file on this server (`localImage
// {path}`, read into the entry: the page cannot open a server path and showed a
// chip with the path), or a remote URL. A remote picture is fetched by the server before the
// entry is written (inlineRemoteImages, the same read Antigravity's journal
// uses: conversation/remote-media.ts); the page never loads one itself.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AgentEvent, AgentToolOutput } from '@kamin/bridge-contracts/agent-events'
import type { ContentBlock } from '@kamin/bridge-contracts/jsonl-types'
import { imageMime, inlineMedia } from '../conversation/media'
import { remoteMedia } from '../conversation/remote-media'

/** Larger pictures stay out of the journal (each entry is sent to the page). */
export const MAX_IMAGE_BYTES = 20 * 1024 * 1024

const REMOTE = /^https?:\/\//i

function serverFile(url: string): string | undefined {
  if (url.startsWith('file:')) {
    try {
      return fileURLToPath(url)
    } catch {
      return undefined
    }
  }
  return path.isAbsolute(url) ? url : undefined
}

export function userContent(event: Extract<AgentEvent, { kind: 'message.user' }>): string | ContentBlock[] {
  if (!event.media?.length) return event.text
  return [
    ...(event.text ? [{ type: 'text' as const, text: event.text }] : []),
    ...event.media.map((m) => codexImageBlock(m.url)),
  ]
}

/** The journal block of one Codex image. */
export function codexImageBlock(url: string): ContentBlock {
  if (/^data:/i.test(url)) {
    const source = inlineMedia(url)
    return source
      ? { type: 'image', source }
      : { type: 'text', text: '[Image unavailable: its inline data cannot be read]' }
  }
  const file = serverFile(url)
  if (file) {
    try {
      const stat = fs.statSync(file)
      if (stat.isFile() && stat.size <= MAX_IMAGE_BYTES) {
        const data = fs.readFileSync(file)
        const mime = imageMime(data)
        if (mime) return { type: 'image', source: { type: 'base64', media_type: mime, data: data.toString('base64') } }
      }
    } catch {
      // Missing or unreadable: named below.
    }
    return { type: 'text', text: `[Image unavailable: ${path.basename(file)}]` }
  }
  return { type: 'text', text: `[Image not loaded: ${url}]` }
}

function remoteUrls(event: AgentEvent): string[] {
  const urls =
    event.kind === 'message.user'
      ? (event.media ?? []).map((m) => m.url)
      : event.kind === 'tool.completed'
        ? event.output.flatMap((o) => (o.type === 'image' ? [o.url] : []))
        : []
  return urls.filter((url) => REMOTE.test(url))
}

/** Whether the event names a remote picture the server must fetch first. */
export function hasRemoteImages(event: AgentEvent): boolean {
  return remoteUrls(event).length > 0
}

/** Runs steps in call order; a synchronous step runs at once unless an
 *  asynchronous one before it is still pending. */
export class InOrder {
  private held: Array<() => void | Promise<void>> | null = null

  get pending(): boolean {
    return this.held !== null
  }

  constructor(private readonly failed: (error: unknown) => void) {}

  run(step: () => void | Promise<void>): void {
    if (this.held) {
      this.held.push(step)
      return
    }
    let pending: void | Promise<void>
    try {
      pending = step()
    } catch (error) {
      this.failed(error)
      return
    }
    if (!pending) return
    this.held = []
    void pending.then(
      () => this.drain(),
      (error: unknown) => {
        this.failed(error)
        return this.drain()
      },
    )
  }

  private async drain(): Promise<void> {
    while (this.held?.length) {
      try {
        const step = this.held.shift()!()
        if (step) await step
      } catch (error) {
        this.failed(error)
      }
    }
    this.held = null
  }
}

/** The event with each remote picture fetched into an inline `data:` URL. A
 *  picture that cannot be fetched, or is not an image, keeps its URL and is
 *  named as not loaded. */
export async function inlineRemoteImages(event: AgentEvent): Promise<AgentEvent> {
  const fetched = new Map<string, string>()
  for (const url of new Set(remoteUrls(event))) {
    try {
      const { bytes } = await remoteMedia(url, MAX_IMAGE_BYTES)
      const mime = imageMime(bytes)
      if (mime) fetched.set(url, `data:${mime};base64,${bytes.toString('base64')}`)
    } catch {
      // Unreachable: named as not loaded.
    }
  }
  const inline = (url: string) => fetched.get(url) ?? url
  if (event.kind === 'message.user') return { ...event, media: event.media?.map((m) => ({ ...m, url: inline(m.url) })) }
  if (event.kind === 'tool.completed')
    return {
      ...event,
      output: event.output.map((o): AgentToolOutput => (o.type === 'image' ? { ...o, url: inline(o.url) } : o)),
    }
  return event
}
