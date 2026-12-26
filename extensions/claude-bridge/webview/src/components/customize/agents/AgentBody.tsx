import type { JSX } from 'preact'
import { PanelError } from '../../ui/PanelError'
import { useFileText } from '../shared/useFileText'
import { SkillContent } from '../skills/SkillContent'

const note = 'padding:12px 0;color:var(--text-muted);font-size:var(--fs-xs);font-style:italic'

/** What an agent is told: its file without the header. */
export function AgentBody({ path }: { path: string }): JSX.Element {
  const { text, failed, retry } = useFileText(path)
  const error = failed && <PanelError message={failed} onRetry={retry} kept />
  if (text === undefined) return error ? <>{error}</> : <div style={note}>Loading…</div>
  const body = text.replace(/^---\s*\n[\s\S]*?\n---\s*\n?/, '').trim()
  return (
    <>
      {error}
      {body ? <SkillContent key={path} content={body} /> : <div style={note}>No body content.</div>}
    </>
  )
}
