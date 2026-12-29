import { Button } from '../../ui/Button'
import type { JSX } from 'preact'
import { useMemo, useState } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { activeTabId } from '../../../signals/tabs'
import { copyWithFeedback } from '../../../lib/clipboard'
import styles from './ToolCard.module.css'

interface BashInput {
  command?: string
  description?: string
  timeout?: number
  run_in_background?: boolean
}

const RESULT_PREVIEW_LINES = 30

/** Bash: render the command as a terminal-styled block with optional
 *  description callout above. Results colour `<stderr>` tags red and
 *  fold long stdout behind an expand toggle. */
export function BashToolRender({ input }: { input: BashInput }): JSX.Element {
  const bridge = useBridge()
  const command = input.command ?? ''

  function reRun(): void {
    const tabId = activeTabId.value
    if (!tabId || !command) return
    bridge.submitText(tabId, command)
  }

  function copyCommand(): void {
    if (!command) return
    void copyWithFeedback(command, 'Copied command')
  }

  function useAsInput(): void {
    if (!command) return
    const w = window as unknown as { __appendToInput?: (text: string) => void }
    w.__appendToInput?.(`\`\`\`bash\n${command}\n\`\`\``)
  }

  return (
    <div>
      {input.description && <div class={styles.note}>{input.description}</div>}
      <div class={styles.card}>
        <pre class={styles.text}><span class={styles.prompt}>$</span>{command}</pre>
      </div>
      <div class={styles.actions}>
        <BlockAction icon="fa-copy" label="Copy" onClick={copyCommand} disabled={!command} />
        <BlockAction icon="fa-rotate-right" label="Re-run" onClick={reRun} disabled={!command} title="Send the same command to the active session" />
        <BlockAction icon="fa-angles-down" label="Use as input" onClick={useAsInput} disabled={!command} title="Paste this command into the input bar as a code block" />
        {(input.timeout !== undefined || input.run_in_background) && (
          <span class={styles.side}>
            {[input.run_in_background && 'in the background', input.timeout !== undefined && `limit ${Math.round(input.timeout / 1000)} s`].filter(Boolean).join(' · ')}
          </span>
        )}
      </div>
    </div>
  )
}

/** Parse a bash tool-result string. CLI tags stderr via `<stderr>...`
 *  blocks and wraps the final exit-code announcement; returns a list of
 *  segments so we can colour them separately. Unwrapped text → stdout. */
// Hard cap on how much of a bash/pwsh result is MOUNTED into the DOM. Every
// other tool result caps (2000 chars), but this path used to render the FULL
// text — a multi-MB stdout (`cat huge.log`, a verbose build) built a giant DOM +
// re-ran parseBashResult/split over the whole string on every render and froze
// the shared renderer thread. We mount only the tail (errors/warnings cluster at
// the end); Copy / Share / Use-as-input still operate on the full text.
const MAX_RESULT_RENDER_CHARS = 200_000

export function BashResultRender({ text, isError }: { text: string; isError: boolean }): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  // Memoise the cap + parse so a scroll/hover re-render doesn't re-split MBs.
  const { renderText, hiddenChars, totalLines, segments } = useMemo(() => {
    const capped = text.length > MAX_RESULT_RENDER_CHARS
    const rt = capped ? text.slice(-MAX_RESULT_RENDER_CHARS) : text
    return { renderText: rt, hiddenChars: text.length - rt.length, totalLines: rt.split('\n').length, segments: parseBashResult(rt) }
  }, [text])
  const shouldFold = !expanded && totalLines > RESULT_PREVIEW_LINES

  function copyOutput(): void {
    if (!text) return
    void copyWithFeedback(text, 'Copied output')
  }

  function shareAsMarkdown(): void {
    // Reconstruct command + output as a self-contained markdown block —
    // useful for pasting into a bug report, slack, or doc.
    const md = '```\n' + text + '\n```'
    void copyWithFeedback(md, 'Copied as markdown')
  }

  function useOutputAsInput(): void {
    if (!text) return
    const w = window as unknown as { __appendToInput?: (text: string) => void }
    // Cap to ~2000 chars so we don't blow up the textarea / context. Most
    // useful slice is the tail (errors, warnings tend to be at the end).
    const slice = text.length > 2000 ? '…\n' + text.slice(-2000) : text
    w.__appendToInput?.(`Here is the output:\n\`\`\`\n${slice}\n\`\`\``)
  }

  return (
    <div class={styles.result}>
      {hiddenChars > 0 && (
        <div class={styles.note}>
          Output truncated — showing last {Math.round(renderText.length / 1000)}KB of {Math.round(text.length / 1000)}KB. Use Copy / Save for the full output.
        </div>
      )}
      <div class={styles.card}>
        <pre class={`${styles.text} ${isError ? styles.failed : ''} ${shouldFold ? styles.folded : ''}`}>
          {segments.map((seg, i) => (
            <span key={i} class={seg.kind === 'stderr' ? styles.stderr : undefined}>{seg.text}</span>
          ))}
        </pre>
      </div>
      <div class={styles.actions}>
        <BlockAction icon="fa-copy" label="Copy output" onClick={copyOutput} disabled={!text} />
        <BlockAction icon="fa-share-nodes" label="Share" onClick={shareAsMarkdown} disabled={!text} title="Copy as markdown for paste into chat / docs" />
        <BlockAction icon="fa-angles-down" label="Use as input" onClick={useOutputAsInput} disabled={!text} title="Paste this output into the input bar (last 2000 chars)" />
        {totalLines > RESULT_PREVIEW_LINES && (
          <Button size="compact" variant="ghost" onClick={() => setExpanded(!expanded)} type="button">
            {expanded ? 'Collapse' : `Show all ${totalLines} lines`}
          </Button>
        )}
      </div>
    </div>
  )
}

/** One action under a card: its icon and its name. */
function BlockAction({ icon, label, onClick, disabled, title }: {
  icon: string; label: string; onClick: () => void; disabled?: boolean; title?: string
}): JSX.Element {
  return (
    <Button size="compact" variant="ghost" onClick={onClick} disabled={disabled} title={title ?? label}>
      <i class={`fas ${icon}`} />
      {label}
    </Button>
  )
}

interface Segment { kind: 'stdout' | 'stderr'; text: string }

function parseBashResult(text: string): Segment[] {
  const re = /<stderr>([\s\S]*?)<\/stderr>/g
  const out: Segment[] = []
  let lastIdx = 0
  let m: RegExpExecArray | null
  while ((m = re.exec(text)) !== null) {
    if (m.index > lastIdx) out.push({ kind: 'stdout', text: text.slice(lastIdx, m.index) })
    out.push({ kind: 'stderr', text: m[1] ?? '' })
    lastIdx = m.index + m[0].length
  }
  if (lastIdx < text.length) out.push({ kind: 'stdout', text: text.slice(lastIdx) })
  return out.length > 0 ? out : [{ kind: 'stdout', text }]
}
