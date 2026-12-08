import type { JSX } from 'preact'
import { useMemo } from 'preact/hooks'
import type { ContentBlock } from '../../types/jsonl'
import { hasCliXmlTags } from './utils'
import { CliXmlContent } from './CliXmlContent'
import { JsonlToolResult } from './JsonlToolResult'

/** Match a bare base64 image URI. Structured results are parsed as a whole. */
function extractDataUri(raw: string): string | null {
  const s = raw.trim()
  if (s.startsWith('data:image/')) {
    const m = s.match(/^data:image\/[\w+.-]+;base64,[A-Za-z0-9+/=\s]+$/)
    return m ? s.replace(/\s+/g, '') : null
  }
  return null
}

interface AttachmentSummary {
  label: string
  detail?: string
}

/** Only an inline picture is drawn. The server puts every engine's picture
 *  into its journal entry; a remote URL (an older journal) is named, never
 *  loaded by the page. */
function safeImageUrl(url: string): string | null {
  const s = url.trim()
  if (s.startsWith('data:image/')) return extractDataUri(s)
  return null
}

function attachmentSummary(src: any): AttachmentSummary {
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
    const anyB = b as any
    if (anyB.type === 'image' && anyB.source) {
      if (anyB.source.type === 'base64' && typeof anyB.source.data === 'string') {
        const media = anyB.source.media_type || 'image/png'
        images.push(`data:${media};base64,${anyB.source.data}`)
        continue
      }
      if (anyB.source.type === 'url' && typeof anyB.source.url === 'string') {
        const safe = safeImageUrl(anyB.source.url)
        if (safe) { images.push(safe); continue }
        attachments.push({ label: 'Image', detail: anyB.source.url })
        continue
      }
    }
    if (anyB.type === 'attachment') {
      attachments.push(attachmentSummary(anyB.source))
      continue
    }
    if (anyB.type === 'tool_reference' && typeof anyB.tool_name === 'string') {
      toolRefs.push(anyB.tool_name)
      continue
    }
    if (anyB.text) {
      const embedded = extractDataUri(String(anyB.text))
      if (embedded) { images.push(embedded); continue }
      textParts.push(String(anyB.text))
      continue
    }
    textParts.push(JSON.stringify(anyB))
  }
  return { text: textParts.join('\n'), images, attachments, toolRefs }
}

export function ToolResultBlock({ block }: { block: ContentBlock }): JSX.Element {
  // Derive text/images/attachments once per content value — parsing reads the
  // full string (a multi-MB JSON tool result), and this component re-runs on
  // every JsonlViewer render (scroll/stream ticks) for up to renderCap blocks.
  const { text, images, attachments, toolRefs } = useMemo(() => {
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

  return (
    <>
      {toolRefs.length > 0 && (
        <div style="display:flex;flex-wrap:wrap;gap:4px;margin:4px 0">
          {toolRefs.map((name, i) => (
            <span
              key={i}
              style="padding:2px 8px;border-radius:var(--radius-xs);background:var(--tint-purple-medium);color:var(--accent-purple);font-size:var(--fs-xs);font-weight:600"
            >
              <i class="fas fa-plug" style="font-size:9px;margin-right:4px" />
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
              style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:var(--radius-xs);background:var(--bg-mantle);border:1px solid var(--bg-surface);color:var(--text-secondary);font-size:var(--fs-code);font-family:ui-monospace,Consolas,monospace"
            >
              <i class="fas fa-paperclip" style="font-size:10px;color:var(--accent-primary)" />
              <span>{att.label}</span>
              {att.detail && <span style="color:var(--text-muted)">· {att.detail}</span>}
            </span>
          ))}
        </div>
      )}
      {images.map((src, i) => (
        <img
          key={i}
          src={src}
          alt="tool result"
          style={`max-width:100%;max-height:420px;margin:4px 0;border-radius:var(--radius-sm);display:block;border:1px solid ${block.is_error ? 'var(--accent-red)' : 'var(--bg-surface)'};cursor:pointer;`}
          onClick={(e) => {
            const img = e.currentTarget as HTMLImageElement
            img.style.maxHeight = img.style.maxHeight === 'none' ? '420px' : 'none'
          }}
        />
      ))}
      {text && (hasCliXmlTags(text)
        ? <CliXmlContent text={text} />
        : <JsonlToolResult content={text} isError={block.is_error} fullLen={block._fullLen} />)}
    </>
  )
}
