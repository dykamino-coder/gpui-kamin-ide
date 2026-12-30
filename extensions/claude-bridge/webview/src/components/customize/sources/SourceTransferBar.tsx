import type { ComponentChildren, JSX } from 'preact'
import type { SourceProgress } from '@kamin/bridge-contracts/extension-source'
import { Button } from '../../ui/Button'
import { count, replacesNothing } from './source-choice'
import type { SourceView } from './useSource'
import styles from './Sources.module.css'

/** How far a transfer is. It takes minutes when there are many files: the line moves also within one thing. */
export function TransferProgress({ at: { done, total, name, part = 0 } }: { at: SourceProgress }): JSX.Element {
  const share = total ? Math.round((done + part) / total * 100) : 0
  return (
    <div class={styles.progress} role="progressbar" aria-valuenow={share} aria-valuemin={0} aria-valuemax={100} aria-label="Bringing">
      <span>{done} of {total}{name && ` · ${name}`}</span>
      <div class={styles.track}><div class={styles.fill} style={`width:${share}%`} /></div>
    </div>
  )
}

/** What came of the last transfer. Why a thing did not come stands in its row;
 *  only what has no such row is named here. `told`: how much came is said elsewhere. */
export function Outcome({ view, told = false, onShow = view.reveal }: { view: SourceView; told?: boolean; onShow?: (key: string) => void }): JSX.Element | null {
  const { result, items, progress } = view
  if (!result || progress) return null
  const { brought, failed } = result
  if (!brought.length && !failed.length) return null
  const signIn = items.filter(item => item.signInAgain && brought.includes(item.key)).map(({ name }) => name)
  if (told && !signIn.length && !failed.length) return null
  const inRow = (key: string) => items.some(item => item.key === key && !!item.error)
  const first = failed.find(({ key }) => inRow(key))
  return (
    <div class={failed.length ? styles.warning : styles.done} role="status">
      <i class={`fas ${failed.length ? 'fa-triangle-exclamation' : 'fa-check'}`} aria-hidden="true" />
      <div class={styles.outcome}>
        {!told && brought.length > 0 && <div>{count(brought.length, 'item')} brought into KBridge.</div>}
        {signIn.length > 0 && <div>Sign in again in Customize → MCP Servers: {signIn.join(', ')}.</div>}
        {failed.length > 0 && <div>{count(failed.length, 'item')} not brought.</div>}
        {failed.filter(({ key }) => !inRow(key)).map(({ key, name, error }) => <div key={key} class={styles.failed}><b>{name}</b> {error}</div>)}
      </div>
      {failed.length > 0 && (
        <div class={styles.buttons}>
          {first && <Button variant="ghost" onClick={() => onShow(first.key)}>Show</Button>}
          {result.review?.length ? <Button disabled={view.loading} onClick={() => onShow(result.review![0]!)}>Review changes</Button>
            : <Button icon="fa-rotate" disabled={view.loading} onClick={() => void view.take(failed.map(({ key }) => key), true)}>Retry</Button>}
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
  /** Leaves the window while the transfer goes on. */
  onLeave?: () => void
  class?: string
  /** What stands at the start of the line in place of the selection. */
  start?: ComponentChildren
  /** False: the result is told elsewhere. */
  outcome?: boolean
}

/** The end of the list: the result, the course of a transfer, and one button. */
export function SourceTransferBar({ view, children, onDone, onBring, onLeave, class: extra, start, outcome = true }: Props): JSX.Element {
  const { progress, keys, chosen, items, result, missing } = view
  // Told elsewhere, a failure has its own buttons there.
  const done = onDone && (outcome ? !!result?.brought.length && !result.failed.length && !keys.length : !!result)
  const free = items.filter(replacesNothing).map(({ key }) => key)
  return (
    <div class={[styles.bar, extra].filter(Boolean).join(' ')}>
      {missing && <div role="status" class={styles.warning}>Select {missing} first. Its local copy is missing or different.</div>}
      {outcome && <Outcome view={view} />}
      {progress && view.showProgress
        ? (
          <div class={styles.going}>
            <TransferProgress at={progress} />
            {onLeave && <Button onClick={onLeave}>Close</Button>}
          </div>
        )
        : (
          <div class={styles.actions}>
            {done ? null : start ?? (chosen.size > 0
              ? <Button variant="ghost" size="compact" class={styles.lead} disabled={!!progress} onClick={() => view.choose([...chosen], false)}>Clear selection</Button>
              : free.length > 0 && <Button variant="ghost" size="compact" class={styles.lead} disabled={!!progress} onClick={() => view.choose(free, true)}>Select all {free.length}</Button>)}
            <span class={styles.spring} />
            {done
              ? <Button variant="primary" onClick={onDone}>{result?.failed.length ? 'Close' : 'Done'}</Button>
              : (
                <>
                  {children}
                  <Button variant="primary" disabled={!!progress || view.loading || !!missing || keys.length === 0} onClick={onBring}>
                    {keys.length ? `Bring ${count(keys.length, 'item')}` : 'Bring'}
                  </Button>
                </>
              )}
          </div>
        )}
    </div>
  )
}
