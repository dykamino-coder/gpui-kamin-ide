import type { JSX } from 'preact'
import { useId } from 'preact/hooks'
import { useStepExpansion } from './step-expansion'
import { ResultHeader } from './ToolHeader'

interface JsonlToolResultProps {
  toolUseId?: string
  content: string
  isError?: boolean
  /** Original char count when `content` was truncated in-memory (heavy-tool-
   *  result offload). Falsy = content is whole; label falls back to its length. */
  fullLen?: number
  initiallyExpanded?: boolean
}

export function JsonlToolResult({ toolUseId, content, isError, fullLen, initiallyExpanded = false }: JsonlToolResultProps): JSX.Element {
  const id = useId()
  const [expanded, setExpanded] = useStepExpansion(toolUseId ? `result-${toolUseId}` : null, initiallyExpanded, initiallyExpanded)

  return (
    <div class={`block-tool-result ${expanded ? 'expanded' : ''}`}>
      <ResultHeader bodyId={id} expanded={expanded} onChange={setExpanded} error={isError} length={fullLen ?? content.length} />
      {expanded && <div id={id} class="result-body" style={isError ? 'color:var(--accent-red)' : undefined}>{content}</div>}
    </div>
  )
}
