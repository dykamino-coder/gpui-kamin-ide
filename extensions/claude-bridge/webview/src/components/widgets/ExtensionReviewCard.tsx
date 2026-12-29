import { Button } from '../ui/Button'
import { useId, useLayoutEffect, useRef, useState } from 'preact/hooks'
import type { ExtensionAction, ExtensionReview, ExtensionRun } from '@kamin/bridge-contracts/extension-review'
import { WidgetHeader } from './WidgetHeader'
import { WidgetBody } from './WidgetBody'
import { WidgetActions } from './WidgetActions'
import styles from './ExtensionReviewCard.module.css'

const VERBS: Record<ExtensionAction, string> = { install: 'Install', update: 'Update', enable: 'Turn on', disable: 'Turn off', remove: 'Remove' }
const RUN_KINDS: Record<ExtensionRun['kind'], [one: string, many: string]> = {
  hook: ['hook', 'hooks'], connector: ['connector (MCP)', 'connectors (MCP)'],
  'language-server': ['language server', 'language servers'], monitor: ['monitor', 'monitors'],
}
const HOLDS = [['skills', 'skill'], ['agents', 'agent'], ['commands', 'command']] as const
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function holds({ holds: contents, runs }: ExtensionReview): string {
  return [
    ...HOLDS.flatMap(([key, name]) => contents?.[key] ? [count(contents[key], name)] : []),
    ...Object.entries(RUN_KINDS).flatMap(([kind, [one, many]]) => {
      const n = runs.filter(run => run.kind === kind).length
      return n ? [count(n, one, many)] : []
    }),
  ].join(', ')
}

/** Everything it starts, with that of the plugins it needs. The first is always in sight. */
function Runs({ review }: { review: ExtensionReview }) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const section = useRef<HTMLElement>(null)
  // The body of a card scrolls: what was asked for comes to its top.
  useLayoutEffect(() => {
    const body = section.current?.closest('.widget-body')
    if (body) body.scrollTop = open ? body.scrollTop + section.current!.getBoundingClientRect().top - body.getBoundingClientRect().top : 0
  }, [open])
  const runs = [...review.runs.map(run => ({ ...run, of: '' })), ...(review.also ?? []).flatMap(({ id, runs }) => runs.map(run => ({ ...run, of: ` of ${id.replace('plugin/', '')}` })))]
  if (!runs.length) return null
  const shown = open ? runs : runs.slice(0, 1)
  return (
    <section class={styles.runs} ref={section}>
      <div class={styles.runsHead}>
        <strong>{review.action === 'disable' || review.action === 'remove' ? 'It ran on your computer' : 'It runs on your computer'}: {runs.length}</strong>
        {runs.length > 1 && (
          <Button size="compact" variant="ghost" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            {open ? 'Show the first' : `Show all ${runs.length}`}
          </Button>
        )}
      </div>
      <ul id={id}>
        {shown.map(({ kind, name, command, of }, at) => (
          <li key={at}><span>{RUN_KINDS[kind][0]} {name}{of}</span><code>{command}</code></li>
        ))}
      </ul>
    </section>
  )
}

/** What an agent wants to change among the extensions. It is asked every time, so there is no "Always". */
export function ExtensionReviewCard({ review, requestId, answered, answer }: {
  review: ExtensionReview
  requestId: string
  answered?: boolean | undefined
  answer: (allow: boolean) => void
}) {
  const verb = VERBS[review.action]
  const contents = holds(review)
  const version = review.before && review.before !== review.version ? `${review.before} → ${review.version}` : review.version
  return (
    <div class={styles.card} role="group" aria-label={`${verb} ${review.kind} ${review.name}`} data-request-id={requestId}>
      <WidgetHeader icon="fas fa-puzzle-piece" title={`${verb} this ${review.kind}?`} />
      <WidgetBody>
        <div class={styles.name}><strong>{review.name}</strong>{version && <span>{version}</span>}</div>
        {review.description && <div class={styles.about}>{review.description}</div>}
        {review.source && <div class={styles.line}>From {review.source}</div>}
        {contents && <div class={styles.line}>Holds {contents}</div>}
        {review.also && <div class={styles.line}>
          {review.action === 'install' || review.action === 'update' ? 'Also installs or turns on' : 'Also turns on'} {review.also.map(({ id, version }) => id.replace('plugin/', '') + (version ? ` ${version}` : '')).join(', ')}
        </div>}
        <Runs review={review} />
        {review.notes?.map(note => <div class={styles.line} key={note}>{note}</div>)}
      </WidgetBody>
      <WidgetActions>
        <Button variant="primary" class="widget-btn accept" onClick={() => answer(true)} disabled={answered}>{verb}</Button>
        <Button variant="danger" class="widget-btn deny" onClick={() => answer(false)} disabled={answered}>Deny</Button>
      </WidgetActions>
    </div>
  )
}
