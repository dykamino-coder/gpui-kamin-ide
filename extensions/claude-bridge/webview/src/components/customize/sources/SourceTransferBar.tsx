import type { ComponentChildren, JSX } from 'preact'
import { Button } from '../../ui/Button'
import { count, replacesNothing } from './source-choice'
import type { SourceView } from './useSource'
import styles from './Sources.module.css'

/** What came of the last transfer, by name where it did not come. */
function Outcome({ view }: { view: SourceView }): JSX.Element | null {
  const { result, items, progress } = view
  if (!result || progress) return null
  const { brought, failed } = result
  const signIn = items.filter(item => item.signInAgain && brought.includes(item.key)).map(({ name }) => name)
  if (!brought.length && !failed.length) return null
  return (
    <div class={failed.length ? styles.warning : styles.done} role="status">
      <i class={`fas ${failed.length ? 'fa-triangle-exclamation' : 'fa-check'}`} aria-hidden="true" />
      <div class={styles.outcome}>
        {brought.length > 0 && <div>{count(brought.length, 'item')} brought.</div>}
        {signIn.length > 0 && <div>Sign in again in MCP Servers: {signIn.join(', ')}.</div>}
        {failed.length > 0 && <div>{count(failed.length, 'item')} not brought:</div>}
        {failed.map(({ key, name, error }) => <div key={key} class={styles.failed}><b>{name}</b> {error}</div>)}
      </div>
      {failed.length > 0 && <Button icon="fa-rotate" onClick={() => void view.take(failed.map(({ key }) => key))}>Retry</Button>}
    </div>
  )
}

interface Props {
  view: SourceView
  /** Buttons beside the main one. */
  children?: ComponentChildren
  onBring: () => void
}

/** The end of the list: the result, the course of a transfer, and one button. */
export function SourceTransferBar({ view, children, onBring }: Props): JSX.Element {
  const { progress, keys, chosen, items } = view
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
            {children}
            <Button variant="primary" icon="fa-download" disabled={keys.length === 0} onClick={onBring}>
              {keys.length ? `Bring ${count(keys.length, 'item')}` : 'Bring'}
            </Button>
          </div>
        )}
    </div>
  )
}
