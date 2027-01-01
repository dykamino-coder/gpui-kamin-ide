import { createHash } from 'node:crypto'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { NavigationDraft } from '@kamin/bridge-submissions/navigation'
import { isPromptImage } from '../conversation/submission-attachments'
import type { AttachmentReader } from '../conversation/media'
import { imageMime } from '../conversation/media'
import { MAX_IMAGE_BYTES } from './codex-media'
import { textInput, type UserInput } from './protocol'
import { keepLatest } from '@kamin/bridge-contracts/keep-latest'

type Image = Extract<UserInput, { type: 'image' }>
export type CodexPrompt = string | (() => Promise<UserInput[]>)
const digest = (url: string) => createHash('sha256').update(url).digest('hex')

/** Read only explicit composer files on their owning client. The app-server
 * runs elsewhere, so it cannot use localImage with a workspace path. */
export class CodexUploads {
  private readonly echoes = new Map<string, string[]>()
  prompt(text: string, draft: NavigationDraft | undefined, read: AttachmentReader, id?: string): CodexPrompt {
    const paths = draft?.attachments.filter(isPromptImage).map((a) => a.path) ?? []
    if (!paths.length) return text
    // Read inside the turn queue. A second send cannot overtake a slow photo.
    return async () => {
      const images: Image[] = []
      let bytes = 0
      for (const file of paths) {
        const { data } = await read(file)
        bytes += Buffer.byteLength(data, 'base64')
        if (bytes > MAX_IMAGE_BYTES) throw new Error('Codex image attachments exceed 20 MiB')
        const mime = imageMime(Buffer.from(data.slice(0, 16), 'base64'))
        if (!mime) throw new Error('Unsupported Codex image attachment')
        images.push({ type: 'image', url: `data:${mime};base64,${data}` })
      }
      if (id) {
        keepLatest(
          this.echoes,
          id,
          images.map((image) => digest(image.url)),
          256,
        )
      }
      return [...textInput(text), ...images]
    }
  }

  /** The client already renders the upload by path. Do not mirror its bytes
   * back into the Bridge journal or duplicate the thumbnail on handoff. */
  project(event: AgentEvent, id?: string): AgentEvent {
    if (!id) return event
    const sent = this.echoes.get(id)
    this.echoes.delete(id)
    // When an item precedes its RPC acceptance, keep the inline original.
    if (!sent || event.kind !== 'message.user' || !event.media?.length) return event
    // Remove only a complete, ordered echo of this submission. Otherwise
    // preserve the whole sequence for matching after the journal row binds.
    const media = event.media
    if (!sent.every((hash, i) => media[i] && digest(media[i].url) === hash)) return event
    return Object.assign({ ...event, media: media.slice(sent.length) }, { uploadEchoRemoved: true })
  }
}
