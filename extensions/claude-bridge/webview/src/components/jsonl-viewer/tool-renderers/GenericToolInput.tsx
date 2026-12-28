import type { JSX } from 'preact'

const LONG_STRING = 120

/** The input of a tool as a table of keys and values instead of a raw
 *  `JSON.stringify`: strings as text (long ones as a pre-wrap block), primitives
 *  as they are, nested objects as collapsed JSON. It serves every tool without
 *  a view of its own (Read, Grep, LspDiagnostics, browser tools, ToolSearch…). */
export function GenericToolInput({ input }: { input: any }): JSX.Element {
  if (input === null || input === undefined) return <></>
  if (typeof input !== 'object' || Array.isArray(input)) {
    return <>{JSON.stringify(input, null, 2)}</>
  }
  const entries = Object.entries(input as Record<string, unknown>)
  if (entries.length === 0) return <></>
  return (
    <div style="white-space:normal;display:flex;flex-direction:column;gap:5px">
      {entries.map(([k, v]) => {
        let val: JSX.Element
        if (typeof v === 'string') {
          val = v.length > LONG_STRING || v.includes('\n')
            ? <div style="white-space:pre-wrap;font-family:var(--font-mono);font-size:12.4px;line-height:1.6;color:var(--text-primary);max-height:240px;overflow-y:auto;border:1px solid var(--ring-soft);background:var(--bg-sidebar);border-radius:var(--radius-md);padding:9px 13px;margin-top:2px">{v}</div>
            : <span style="color:var(--text-primary);overflow-wrap:anywhere">{v}</span>
        } else if (typeof v === 'number' || typeof v === 'boolean') {
          val = <span style="color:var(--text-primary)">{String(v)}</span>
        } else {
          val = <span style="color:var(--text-muted);font-size:var(--fs-code);font-family:var(--font-mono)">{JSON.stringify(v)}</span>
        }
        return (
          <div key={k} style="display:flex;gap:8px;align-items:baseline;flex-wrap:wrap">
            <span style="color:var(--text-muted);font-size:12.3px;min-width:72px;flex-shrink:0">{k}</span>
            <div style="min-width:0;flex:1">{val}</div>
          </div>
        )
      })}
    </div>
  )
}
