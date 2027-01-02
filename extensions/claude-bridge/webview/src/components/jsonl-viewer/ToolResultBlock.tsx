import { unfinishedCall } from '@kamin/bridge-client/chat-view'
import { hasImageDataPrefix } from '@kamin/bridge-contracts/workspace-draft'
import { HistoryImage } from './HistoryImage'
import type { JSX } from 'preact'
import { useMemo } from 'preact/hooks'
import type { ContentBlock } from '../../types/jsonl'
import { hasCliXmlTags } from './cli-xml'
import { CliXmlContent } from './CliXmlContent'
import { JsonlToolResult } from './JsonlToolResult'

/** Match a bare base64 image URI. Structured results are parsed as a whole. */
function extractDataUri(raw: string): string | null {
  const s = raw.trim()
  if (hasImageDataPrefix(s)) {
    const m = s.match(/^data:image\/[\w+.-]+;base64,[A-Za-z0-9+/=\s]+$/)
    return m ? s.replace(/\s+/g, '') : null
  }
  return null
}

interface AttachmentSummary {
  label: string
  detail?: string
}

/** An image or attachment source as an engine wrote it: any field may be missing. */
interface MediaSource { type?: string; media_type?: string; data?: string; url?: string }

function attachmentSummary(src: MediaSource | undefined): AttachmentSummary {
  if (src?.type === 'base64') {
    const mime = typeof src.media_type === 'string' && src.media_type ? src.media_type : 'application/octet-stream'
    const approxBytes = typeof src.data === 'string' ? Math.floor((src.data.length * 3) / 4) : 0
    const size = approxBytes >= 1024 ? `${(approxBytes / 1024).toFixed(1)} KB` : `${approxBytes} B`
    return { label: mime, detail: approxBytes > 0 ? size : undefined }
  }
  if (src?.type === 'url' && typeof src.url === 'string') {
    return { label: 'Attachment', detail: src.url }
  }
  return { label: 'Attachment' }
}

/** Walk a structured content array for image, attachment and tool_reference
 *  blocks. Text blocks flatten to a single string; images become safe src URIs
 *  (supporting both base64 and URL sources across all three engines);
 *  non-image attachments render as compact chips rather than raw base64 JSON. */
function splitStructuredContent(
  blocks: ContentBlock[],
): { text: string; images: string[]; attachments: AttachmentSummary[]; toolRefs: string[] } {
  const textParts: string[] = []
  const images: string[] = []
  const attachments: AttachmentSummary[] = []
  const toolRefs: string[] = []
  for (const b of blocks) {
    const source: MediaSource | undefined = b.source
    if ((b.type === 'image' || (b.type === 'attachment' &&
        (source?.media_type?.startsWith?.('image/') || hasImageDataPrefix(source?.url)))) && source) {
      if (source.type === 'base64' && typeof source.data === 'string') {
        const media = source.media_type || 'image/png'
        images.push(`data:${media};base64,${source.data}`)
        continue
      }
      if (source.type === 'url' && typeof source.url === 'string') {
        const safe = extractDataUri(source.url)
        if (safe) { images.push(safe); continue }
        attachments.push({ label: 'Image', detail: source.url })
        continue
      }
    }
    if (b.type === 'attachment') {
      attachments.push(attachmentSummary(source))
      continue
    }
    if (b.type === 'tool_reference' && typeof b.tool_name === 'string') {
      toolRefs.push(b.tool_name)
      continue
    }
    if (b.text) {
      const embedded = extractDataUri(String(b.text))
      if (embedded) { images.push(embedded); continue }
      textParts.push(String(b.text))
      continue
    }
    textParts.push(JSON.stringify(b))
  }
  return { text: textParts.join('\n'), images, attachments, toolRefs }
}

/** `opened`: the caller already unfolded a result, so its text shows at once. */
export function ToolResultBlock({ block, opened = false }: { block: ContentBlock; opened?: boolean }): JSX.Element {
  // Derive text/images/attachments once per content value — parsing reads the
  // full string (a multi-MB JSON tool result), and this component re-runs on
  // every JsonlViewer render (scroll/stream ticks) for up to renderCap blocks.
  const { text: raw, images, attachments, toolRefs } = useMemo(() => {
    let text = ''
    let images: string[] = []
    let attachments: AttachmentSummary[] = []
    let toolRefs: string[] = []
    if (typeof block.content === 'string') {
      let structured: ContentBlock[] | undefined
      try {
        const parsed: unknown = JSON.parse(block.content)
        const blocks = Array.isArray(parsed) ? parsed : [parsed]
        if (blocks.length && blocks.every(item => item && typeof item === 'object' && typeof item.type === 'string') &&
            blocks.some(item => item.type === 'image' || item.type === 'attachment' || item.type === 'tool_reference')) structured = blocks
      } catch { /* Ordinary text remains text. */ }
      if (structured) return splitStructuredContent(structured)
      const uri = extractDataUri(block.content)
      if (uri) images.push(uri)
      else text = block.content
    } else if (Array.isArray(block.content)) {
      const split = splitStructuredContent(block.content as ContentBlock[])
      text = split.text
      images = split.images
      attachments = split.attachments
      toolRefs = split.toolRefs
    } else if (block.content != null) {
      text = JSON.stringify(block.content)
    } else {
      text = '(no content)'
    }
    return { text, images, attachments, toolRefs }
  }, [block.content])
  const text = unfinishedCall(raw, block.is_error) ?? raw

  return (
    <>
      {toolRefs.length > 0 && (
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin:4px 0">
          {toolRefs.map((name, i) => (
            <span
              key={i}
              style="padding:2px 8px;border-radius:6px;background:var(--bg-surface);color:var(--text-secondary);font-size:12px"
            >
              <i class="fas fa-plug" style="font-size:12px;margin-right:4px" />
              {name}
            </span>
          ))}
        </div>
      )}
      {attachments.length > 0 && (
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin:4px 0">
          {attachments.map((att, i) => (
            <span
              key={i}
              class="attachment-chip"
              style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--radius-xs);background:var(--bg-raised);border:1px solid var(--ring-soft);color:var(--text-secondary);font-size:var(--fs-code);font-family:var(--font-mono)"
            >
              <i class="fas fa-paperclip" style="font-size:13px;color:var(--text-secondary)" />
              <span>{att.label}</span>
              {att.detail && <span style="color:var(--text-muted)">· {att.detail}</span>}
            </span>
          ))}
        </div>
      )}
      {images.map((src, i) => (
        <HistoryImage key={i} src={src} alt="Chat image" />
      ))}
      {text && (hasCliXmlTags(text)
        ? <CliXmlContent text={text} />
        : opened ? <div>{text}</div>
        : <JsonlToolResult toolUseId={block.tool_use_id} content={text} isError={block.is_error} fullLen={block._fullLen} />)}
    </>
  )
}
