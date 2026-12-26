import type { JSX } from 'preact'
import { useState } from 'preact/hooks'

/** An Agent call (a subagent's start) from the history: a card with the name,
 *  the type and the description. A click opens the prompt, which is long and
 *  rarely needed; the live work of an agent is in the Agents panel. */
export function AgentToolRender({ input }: { input: any }): JSX.Element {
  const [promptOpen, setPromptOpen] = useState(false)
  const name = typeof input?.name === 'string' ? input.name : ''
  const subagentType = typeof input?.subagent_type === 'string' ? input.subagent_type : ''
  const description = typeof input?.description === 'string' ? input.description : ''
  const prompt = typeof input?.prompt === 'string' ? input.prompt : ''
  if (!name && !subagentType && !description && !prompt) {
    return <>{JSON.stringify(input, null, 2)}</>
  }
  return (
    <div style="white-space:normal;display:flex;flex-direction:column;gap:6px">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <i class="fas fa-robot" style="color:var(--accent-purple);font-size:11px" />
        {name && <span style="font-weight:600;font-size:var(--fs-sm)">{name}</span>}
        {subagentType && (
          <span style="padding:1px 6px;border-radius:var(--radius-xs);background:var(--tint-purple-medium);color:var(--accent-purple);font-size:var(--fs-xs);font-weight:600;text-transform:uppercase;letter-spacing:0.03em">
            {subagentType}
          </span>
        )}
      </div>
      {description && <div style="color:var(--text-secondary);font-size:var(--fs-xs)">{description}</div>}
      {prompt && (
        <div>
          <span
            onClick={(e) => { e.stopPropagation(); setPromptOpen(!promptOpen) }}
            style="cursor:pointer;color:var(--text-muted);font-size:var(--fs-xs);user-select:none"
          >
            <i class={`fas fa-chevron-${promptOpen ? 'down' : 'right'}`} style="font-size:9px;margin-right:4px" />
            prompt · {prompt.length} chars
          </span>
          {promptOpen && (
            <div style="white-space:pre-wrap;font-size:var(--fs-xs);color:var(--text-secondary);margin-top:4px;max-height:300px;overflow-y:auto;background:var(--overlay-soft);border-radius:var(--radius-sm);padding:6px 8px">
              {prompt}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
