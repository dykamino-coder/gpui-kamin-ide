import { compactNumber } from '@kamin/bridge-contracts/number-format'
import type { JSX } from 'preact'
import { useState } from 'preact/hooks'

interface JsonlToolResultProps {
  toolUseId?: string
  content: string
  isError?: boolean
  /** Original char count when `content` was truncated in-memory (heavy-tool-
   *  result offload). Falsy = content is whole; label falls back to its length. */
  fullLen?: number
  initiallyExpanded?: boolean
}

export function JsonlToolResult({ content, isError, fullLen, initiallyExpanded = false }: JsonlToolResultProps): JSX.Element {
  const [expanded, setExpanded] = useState(initiallyExpanded)

  return (
    <div class={`block-tool-result ${expanded ? 'expanded' : ''}`}>
      <div class="result-header" onClick={() => setExpanded(!expanded)}>
        <span class="result-arrow">
          <i class={isError ? 'fas fa-circle-xmark' : 'fas fa-chevron-right'} style={isError ? 'color:var(--accent-red)' : undefined} />
        </span>
        {' '}Result{' '}
        <span style={`color:${isError ? 'var(--accent-red)' : 'var(--text-disabled)'};font-size:var(--fs-xs)`}>
          {compactNumber(fullLen ?? content.length)} chars
        </span>
      </div>
      <div class="result-body" style={isError ? 'color:var(--accent-red)' : undefined}>
        {expanded ? content : ''}
      </div>
    </div>
  )
}
