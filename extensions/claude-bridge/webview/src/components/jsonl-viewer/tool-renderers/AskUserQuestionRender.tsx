import type { JSX } from 'preact'

interface QuestionOption { label?: string; description?: string }
interface Question {
  header?: string
  question?: string
  options?: QuestionOption[]
  multiSelect?: boolean
}

/** AskUserQuestion from the history (a replayed transcript). ElicitationWidget
 *  draws a live question; the generic JSON block made an old one and its options
 *  hard to read. The person's answer comes as the next user message, so here is
 *  only the question with its options. */
export function AskUserQuestionRender({ input }: { input: any }): JSX.Element {
  const questions: Question[] = Array.isArray(input?.questions) ? input.questions : []
  if (questions.length === 0) return <>{JSON.stringify(input, null, 2)}</>
  return (
    <div style="display:flex;flex-direction:column;gap:8px;white-space:normal">
      {questions.map((q, qi) => (
        <div key={qi} style="border:1px solid var(--ring-soft);background:var(--bg-sidebar);border-radius:var(--radius-md);padding:12px 14px">
          <div style="display:flex;align-items:baseline;gap:6px;margin-bottom:4px">
            {q.header && (
              <span style="padding:1px 7px;border-radius:6px;background:var(--bg-surface);color:var(--text-secondary);font-size:12px;font-weight:500;flex-shrink:0">
                {q.header}
              </span>
            )}
            {q.multiSelect && (
              <span style="color:var(--text-muted);font-size:var(--fs-xs);flex-shrink:0">several can be chosen</span>
            )}
          </div>
          {q.question && <div style="white-space:pre-wrap;margin-bottom:8px;font-size:13.5px;font-weight:500">{q.question}</div>}
          {Array.isArray(q.options) && q.options.length > 0 && (
            <div style="display:flex;flex-direction:column;gap:4px">
              {q.options.map((o, oi) => (
                <div key={oi} style="padding:8px 12px;border-radius:10px;background:var(--bg-raised)">
                  <div style="font-size:13.5px">{o.label ?? ''}</div>
                  {o.description && (
                    <div style="color:var(--text-muted);font-size:12.3px;white-space:pre-wrap">{o.description}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  )
}
