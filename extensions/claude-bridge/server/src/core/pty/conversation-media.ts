// Uploaded paths belong to the workspace host, not the server filesystem.
// Supply that host's ordinary Read port to every native continuation operation.
import type { EngineDriver } from './engine-driver'
import type { PtySession } from './types'
import type { AttachmentReader } from '../conversation/media'
import { sendMcpCall } from './session-mcp-call'

export function workspaceAttachments(session: PtySession): AttachmentReader {
  return async (file) => {
    const result = (await sendMcpCall(session, 'Read', { file_path: file }, AbortSignal.timeout(30_000))) as {
      isError?: boolean
      content?: Array<{ type: string; data?: string; mimeType?: string }>
    }
    const image = !result?.isError && result?.content?.find((block) => block.type === 'image' && block.data)
    if (!image || !image.data) throw new Error('The workspace could not read the original image')
    return { type: 'base64', media_type: image.mimeType ?? 'application/octet-stream', data: image.data }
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
