import type { JSX } from 'preact'
import { handlerSummary, handlerTypeLabel, notRunByBridge, splitSummary, type ApprovalHandler } from './hook-approval-display'

/** What a hook runs, on one line. In a narrow panel the folders before the script
 *  give way; the script and its arguments stay, on more lines when they are long.
 *  A prompt or an address has no such part and is cut at its end. */
function Summary({ handler }: { handler: ApprovalHandler }): JSX.Element {
  const summary = handlerSummary(handler)
  const [head, tail] = handlerTypeLabel(handler) === 'command' ? splitSummary(summary) : [summary, '']
  return (
    <span
      title={summary}
      style="display:flex;align-items:flex-start;margin-top:2px;min-width:0;font-family:var(--font-mono);font-size:var(--fs-xs);color:var(--text-secondary)"
    >
      {head && (
        <span data-summary-head style="flex:0 1000 auto;min-width:min(6ch,30%);white-space:pre;overflow:hidden;text-overflow:ellipsis">{head}</span>
      )}
      {tail && (
        <span
          data-summary-tail
          style={`flex:0 0 auto;max-width:${head ? 'calc(100% - min(6ch,30%))' : '100%'};overflow:hidden;overflow-wrap:anywhere;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3`}
        >
          {tail}
        </span>
      )}
    </span>
  )
}

/** The summary, and the truth about a hook Bridge has no way to run. */
export function HookSummaryLine({ handler, event }: { handler: ApprovalHandler; event: string }): JSX.Element {
  const notRun = notRunByBridge(handler, event)
  return (
    <>
      <Summary handler={handler} />
      {notRun && <span data-not-run style="display:block;margin-top:2px;font-size:var(--fs-xs);color:var(--accent-orange)">{notRun}</span>}
    </>
  )
}
