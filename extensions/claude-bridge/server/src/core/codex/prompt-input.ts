import { createHash } from 'node:crypto'
import type { AgentEvent } from '@kamin/bridge-contracts/agent-events'
import type { NavigationDraft } from '@kamin/bridge-submissions/navigation'
import type { AttachmentReader } from '../conversation/media'
import { imageMime } from '../conversation/media'
import { MAX_IMAGE_BYTES } from './codex-media'
import { textInput, type UserInput } from './protocol'

type Image = Extract<UserInput, { type: 'image' }>
export type CodexPrompt = string | (() => Promise<UserInput[]>)
const digest = (url: string) => createHash('sha256').update(url).digest('hex')

/** Read only explicit composer files on their owning client. The app-server
 * runs elsewhere, so it cannot use localImage with a workspace path. */
export class CodexUploads {
  private readonly echoes = new Map<string, string>()
  prompt(text: string, draft: NavigationDraft | undefined, read: AttachmentReader): CodexPrompt {
    const paths = new Set(
      draft?.attachments
        .map((a) => a.path)
        .filter((file) => /\.(png|jpe?g|gif|webp)$/i.test(file) && text.includes(file)),
    )
    if (!paths.size) return text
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
      let i = 0
      for (const file of paths) {
        this.echoes.set(digest(images[i++]!.url), file)
        if (this.echoes.size > 256) this.echoes.delete(this.echoes.keys().next().value!)
      }
      return [...textInput(text), ...images]
    }
  }

  /** The client already renders the upload by path. Do not mirror its bytes
   * back into the Bridge journal or duplicate the thumbnail on handoff. */
  project(event: AgentEvent): AgentEvent {
    if (event.kind !== 'message.user' || !event.media?.length || !this.echoes.size) return event
    const media = event.media.filter(({ url }) => {
      if (!url.startsWith('data:')) return true
      const file = this.echoes.get(digest(url))
      return !file || !event.text.includes(file)
    })
    return media.length === event.media.length ? event : { ...event, media }
  }
}
