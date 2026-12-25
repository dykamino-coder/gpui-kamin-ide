import type { JSX } from 'preact'
import { useEffect } from 'preact/hooks'
import { onPageShown } from '../../../lib/page-shown'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import { SourcePicker } from './SourcePicker'
import { SourceTransferBar } from './SourceTransferBar'
import { useSource } from './useSource'
import styles from './Sources.module.css'

/** What a person has in Claude Code and may bring into Bridge. */
export function SourcesPanel(): JSX.Element {
  const view = useSource('claude')
  const { list, items, error, loading, load } = view
  const busy = loading || !!view.progress

  // KaminIDE keeps the page alive while it is not shown: only a shown one reads the folder.
  useEffect(() => {
    const read = () => { void load() }
    if (!document.hidden) read()
    return onPageShown(read)
  }, [load])

  return (
    <div class={styles.panel}>
      <div class={styles.top}>
        <div class={styles.title}>
          <h2><i class="fas fa-download" aria-hidden="true" /> Bring from Claude Code</h2>
          <Button icon={loading ? 'fa-spinner fa-spin' : 'fa-rotate'} disabled={busy} onClick={() => void load()}>Reload</Button>
        </div>
        <p>Bridge works with its own copies in ~/.kbridge. Choose what to copy there from ~/.claude, which stays as it is.</p>
      </div>
      {error
        ? <PanelError message={error} onRetry={() => void load()} />
        : !list
          ? <ListSkeleton rows={8} toolbar />
          : items.length === 0 && list.unreadable.length === 0
            ? <EmptyState icon="fa-download" title="Nothing to bring." hint="There are no plugins, hooks, skills or connectors in ~/.claude." />
            : <SourcePicker view={view} />}
      {list && items.length > 0 && <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} />}
    </div>
  )
}
