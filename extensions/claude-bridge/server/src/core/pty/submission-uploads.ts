import fs from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { SubmissionReceiptFields } from '@kamin/bridge-submissions'
import { isPromptImage, rememberAttachments, uploadFile, type Uploads } from '../conversation/submission-attachments'
import { rootKey, uploadContext } from '../conversation/upload-manifest'
import { cachedMedia, saveMedia } from '../conversation/media-sidecar'
import type { AttachmentReader } from '../conversation/media'
import type { PtySession } from '../types/pty'
import { LEGACY_AGENT_ENGINE } from '../engine/engines'

/** Freeze the upload identities and storage namespace before the first read.
 * A new native conversation may still be waiting for its own id. */
export class SubmissionUploads {
  private readonly engine: string
  private readonly owner: string
  private readonly files: Uploads
  private saved = false
  private cancelled = false
  private ready?: Promise<void>

  constructor(
    session: PtySession,
    nativeId: string | undefined,
    private id: string,
    files: Uploads,
  ) {
    this.engine = session.engine ?? LEGACY_AGENT_ENGINE
    this.owner =
      session.conversation?.id ?? nativeId ?? session.cliConversationId ?? rootKey(session.settingsDir ?? session.id)
    this.files = files.map((file) => ({ ...file, uploadId: randomUUID() }))
  }

  context() {
    if (this.cancelled) return null
    return uploadContext(this.owner, undefined, this.id, this.files)
  }

  record(identity: string | (() => string | undefined | null) | undefined | null, receipt?: SubmissionReceiptFields) {
    if (this.saved || this.cancelled) return
    if (receipt?.rejected || receipt?.state === 'cancelled') {
      this.cancelled = true
      void this.ready
        ?.catch(() => {})
        .then(() =>
          Promise.all(
            this.files.filter(isPromptImage).map((file) => fs.promises.rm(this.location(file), { force: true })),
          ),
        )
        .catch(() => {})
      return
    }
    // Rejecting a delivery must not access a closed or unavailable conversation.
    if (receipt?.state !== 'read' || !receipt.uuid) return
    const nativeId = typeof identity === 'function' ? identity() : identity
    if (!nativeId) return
    rememberAttachments(this.engine, nativeId, receipt.uuid, this.files, this.id, this.owner)
    this.saved = true
  }

  private location(file: Uploads[number]) {
    return uploadFile(this.engine, this.owner, this.id, file.uploadId!)
  }

  /** Stage immutable bytes before any engine can accept the message. A
   * rejected preparation publishes neither a row nor a receipt pointing here. */
  prepare(read: AttachmentReader) {
    if (!this.files.some(isPromptImage)) return
    return (this.ready ??= this.capture(read))
  }

  private async capture(read: AttachmentReader) {
    for (const file of this.files)
      if (!this.cancelled && isPromptImage(file)) {
        const data = await read(file.path)
        if (this.cancelled) return
        await saveMedia(this.location(file), data)
      }
  }

  async image(path: string, index: number) {
    const file = this.files.filter(isPromptImage)[index]
    if (this.cancelled || file?.path !== path) throw new Error('Original upload is unavailable')
    const snapshot = file && (await cachedMedia(this.location(file)))
    if (!snapshot) throw new Error('Original upload is unavailable')
    return snapshot
  }
}
