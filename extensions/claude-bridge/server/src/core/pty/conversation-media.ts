// Uploaded paths belong to the workspace host, not the server filesystem.
// Supply that host's ordinary Read port to every native continuation operation.
import type { EngineDriver } from './engine-driver'
import type { PtySession } from '../types/pty'
import type { AttachmentReader } from '../conversation/media'
import { saveMedia } from '../conversation/media-sidecar'
import { rootKey } from '../conversation/upload-manifest'
import { uploadFile } from '../conversation/submission-attachments'
import { submissionNativeId } from './submission-receipts'
import { sendMcpCall } from './session-mcp-call'
import { sendToClient } from './session-io'
import type { WebSocket } from 'ws'
import { randomUUID } from 'node:crypto'
import { registeredTimers } from '../utils/registered-timers'

const { clearTimeout, setTimeout } = registeredTimers('core.pty.conversation-media')

function originalImage(result: unknown) {
  const value = result as { isError?: boolean; content?: Array<{ type: string; data?: string; mimeType?: string }> }
  const image = !value?.isError && value?.content?.find((block) => block.type === 'image' && block.data)
  if (!image || !image.data) throw new Error('The workspace could not read the original image')
  return { type: 'base64' as const, media_type: image.mimeType ?? 'application/octet-stream', data: image.data }
}

// Cold resume needs the workspace before a PTY/session binding exists. Only
// the already validated requesting socket may answer these bounded Read calls.
const preparing = new WeakMap<WebSocket, Map<string, (result: unknown, error?: string) => void>>()
const settled = new WeakMap<WebSocket, Set<string>>()

export function settlePreparationAttachment(
  ws: WebSocket,
  message: { type: string; requestId: string; result?: unknown; reason?: string },
): boolean {
  const finish = preparing.get(ws)?.get(message.requestId)
  if (!finish) return settled.get(ws)?.has(message.requestId) ?? false
  finish(message.result, message.type === 'mcp:denied' ? (message.reason ?? 'Workspace Read denied') : undefined)
  return true
}

export function preparationWorkspaceAttachments(ws: WebSocket): AttachmentReader {
  return async (file) =>
    originalImage(
      await new Promise<unknown>((resolve, reject) => {
        const id = randomUUID()
        let calls = preparing.get(ws)
        if (!calls) preparing.set(ws, (calls = new Map()))
        const timer = setTimeout(() => finish(undefined, 'Workspace Read timed out during resume'), 30_000)
        const finish = (result: unknown, error?: string) => {
          clearTimeout(timer)
          calls.delete(id)
          let ids = settled.get(ws)
          if (!ids) settled.set(ws, (ids = new Set()))
          ids.add(id)
          if (ids.size > 256) ids.delete(ids.values().next().value!)
          if (error) reject(new Error(error))
          else resolve(result)
        }
        calls.set(id, finish)
        if (
          !sendToClient(ws, {
            type: 'mcp:call',
            requestId: id,
            toolName: 'Read',
            input: { file_path: file },
            preparation: true,
          })
        )
          finish(undefined, 'Workspace is disconnected during resume')
      }),
    )
}

export function workspaceAttachments(session: PtySession, id?: string): AttachmentReader {
  return async (file) => {
    const owner =
      session.conversation?.id ??
      submissionNativeId(session) ??
      session.cliConversationId ??
      (session.settingsDir && rootKey(session.settingsDir))
    const data = originalImage(await sendMcpCall(session, 'Read', { file_path: file }, AbortSignal.timeout(30_000)))
    if (id && owner && session.engine) await saveMedia(uploadFile(session.engine, owner, id, file), data)
    return data
  }
}

export function withWorkspaceAttachments(driver: EngineDriver, session?: PtySession | AttachmentReader): EngineDriver {
  if (!session || !driver.continuation) return driver
  const native = driver.continuation
  const readAttachment = typeof session === 'function' ? session : workspaceAttachments(session)
  return {
    ...driver,
    continuation: {
      ...native,
      ...(native.seed && {
        seed: (target, items, context) => native.seed!(target, items, { ...context, readAttachment }),
      }),
      ...(native.sync && {
        sync: (target, items, context) => native.sync!(target, items, { ...context, readAttachment }),
      }),
      ...(native.syncOpen && {
        syncOpen: (target, items, context) => native.syncOpen!(target, items, { ...context, readAttachment }),
      }),
    },
  }
}
