import type { ComponentChildren, JSX } from 'preact'
import { Button } from '../../ui/Button'
import { count, replacesNothing } from './source-choice'
import type { SourceView } from './useSource'
import styles from './Sources.module.css'

/** What came of the last transfer. Why a thing did not come stands in its row;
 *  only what has no such row is named here. */
function Outcome({ view }: { view: SourceView }): JSX.Element | null {
  const { result, items, progress } = view
  if (!result || progress) return null
  const { brought, failed } = result
  if (!brought.length && !failed.length) return null
  const signIn = items.filter(item => item.signInAgain && brought.includes(item.key)).map(({ name }) => name)
  const inRow = (key: string) => items.some(item => item.key === key && !!item.error)
  const first = failed.find(({ key }) => inRow(key))
  return (
    <div class={failed.length ? styles.warning : styles.done} role="status">
      <i class={`fas ${failed.length ? 'fa-triangle-exclamation' : 'fa-check'}`} aria-hidden="true" />
      <div class={styles.outcome}>
        {brought.length > 0 && <div>{count(brought.length, 'item')} brought into Bridge.</div>}
        {signIn.length > 0 && <div>Sign in again in Customize → MCP Servers: {signIn.join(', ')}.</div>}
        {failed.length > 0 && <div>{count(failed.length, 'item')} not brought.</div>}
        {failed.filter(({ key }) => !inRow(key)).map(({ key, name, error }) => <div key={key} class={styles.failed}><b>{name}</b> {error}</div>)}
      </div>
      {failed.length > 0 && (
        <div class={styles.buttons}>
          {first && <Button variant="ghost" onClick={() => view.reveal(first.key)}>Show</Button>}
          <Button icon="fa-rotate" onClick={() => void view.take(failed.map(({ key }) => key))}>Retry</Button>
        </div>
      )}
    </div>
  )
}

interface Props {
  view: SourceView
  /** Buttons beside the main one. */
  children?: ComponentChildren
  /** Closes the question once everything chosen has come. */
  onDone?: () => void
  onBring: () => void
}

/** The end of the list: the result, the course of a transfer, and one button. */
export function SourceTransferBar({ view, children, onDone, onBring }: Props): JSX.Element {
  const { progress, keys, chosen, items, result } = view
  const done = onDone && !!result?.brought.length && !result.failed.length && !keys.length
  const free = items.filter(replacesNothing).map(({ key }) => key)
  const share = progress && progress.total ? Math.round(progress.done / progress.total * 100) : 0
  return (
    <div class={styles.bar}>
      <Outcome view={view} />
      {progress
        ? (
          <div class={styles.progress} role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} aria-label="Bringing">
            <div class={styles.fill} style={`width:${share}%`} />
            <span>{progress.done} of {progress.total}{progress.name && ` · ${progress.name}`}</span>
          </div>
        )
        : (
          <div class={styles.actions}>
            {chosen.size > 0
              ? <button type="button" class={styles.link} onClick={() => view.choose([...chosen], false)}>Clear selection</button>
              : free.length > 0 && <button type="button" class={styles.link} onClick={() => view.choose(free, true)}>Select all {free.length}</button>}
            <span class={styles.spring} />
            {done
              ? <Button variant="primary" icon="fa-check" onClick={onDone}>Done</Button>
              : (
                <>
                  {children}
                  <Button variant="primary" icon="fa-download" disabled={keys.length === 0} onClick={onBring}>
                    {keys.length ? `Bring ${count(keys.length, 'item')}` : 'Bring'}
                  </Button>
                </>
              )}
          </div>
        )}
    </div>
  )
}
