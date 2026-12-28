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
    <div style="white-space:normal;display:flex;flex-direction:column;gap:6px;padding:10px 14px">
      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap">
        <i class="fas fa-robot" style="color:var(--text-muted);font-size:15px" />
        {name && <span style="font-weight:500;font-size:13.5px">{name}</span>}
        {subagentType && (
          <span style="padding:1px 7px;border-radius:6px;background:var(--bg-surface);color:var(--text-secondary);font-size:12px;font-weight:500;flex-shrink:0">
            {subagentType}
          </span>
        )}
      </div>
      {description && <div style="color:var(--text-secondary);font-size:13px">{description}</div>}
      {prompt && (
        <div>
          <span
            onClick={(e) => { e.stopPropagation(); setPromptOpen(!promptOpen) }}
            style="cursor:pointer;color:var(--text-muted);font-size:12.3px;user-select:none"
          >
            <i class={`fas fa-chevron-${promptOpen ? 'down' : 'right'}`} style="font-size:12px;margin-right:4px" />
            prompt · {prompt.length} chars
          </span>
          {promptOpen && (
            <div style="white-space:pre-wrap;font-size:13px;line-height:1.55;color:var(--text-secondary);margin-top:6px;max-height:300px;overflow-y:auto;border:1px solid var(--ring-soft);background:var(--bg-sidebar);border-radius:var(--radius-md);padding:10px 14px">
              {prompt}
            </div>
          )}
        </div>
      )}
    </div>
  )
}
