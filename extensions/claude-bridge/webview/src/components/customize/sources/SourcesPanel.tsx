import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { SourceInfo } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { onPageShown } from '../../../lib/page-shown'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import { PanelTabs } from '../../ui/PanelTabs'
import { SourcePicker } from './SourcePicker'
import { SourceTransferBar } from './SourceTransferBar'
import { useSource } from './useSource'
import styles from './Sources.module.css'

/** What a person has in one program and may bring into Bridge. */
function SourcePage({ from }: { from: SourceInfo }): JSX.Element {
  const view = useSource(from)
  const { list, items, error, loading, load } = view
  const busy = loading || !!view.progress

  // KaminIDE keeps the page alive while it is not shown: only a shown one reads the folder.
  useEffect(() => {
    const read = () => { void load() }
    if (!document.hidden) read()
    return onPageShown(read)
  }, [load])

  return (
    <>
      <div class={styles.top}>
        <div class={styles.title}>
          <h2><i class="fas fa-download" aria-hidden="true" /> Bring from {from.name}</h2>
          <Button icon={loading ? 'fa-spinner fa-spin' : 'fa-rotate'} disabled={busy} onClick={() => void load()}>Reload</Button>
        </div>
        <p>Bridge works with its own copies in ~/.kbridge. Choose what to copy there from {from.folder}, which stays as it is.</p>
      </div>
      {error
        ? <PanelError message={error} onRetry={() => void load()} />
        : !list
          ? <ListSkeleton rows={8} toolbar />
          : items.length === 0 && list.unreadable.length === 0
            ? <EmptyState icon="fa-download" title="Nothing to bring." hint={`There are no plugins, hooks, skills or connectors in ${from.folder}.`} />
            : <SourcePicker view={view} />}
      {list && items.length > 0 && <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} />}
    </>
  )
}

/** The programs found on this computer, one at a time. */
export function SourcesPanel(): JSX.Element {
  const bridge = useBridge()
  const [found, setFound] = useState<SourceInfo[]>()
  const [error, setError] = useState<string>()
  const [chosen, setChosen] = useState<SourceInfo['id']>()

  const look = () => {
    void bridge.getSources().then(
      (sources) => { setFound(sources); setError(undefined) },
      (failure: unknown) => setError(failure instanceof Error ? failure.message : String(failure)),
    )
  }
  useEffect(() => {
    if (!document.hidden) look()
    return onPageShown(look)
  }, [bridge])

  const from = found?.find(({ id }) => id === chosen) ?? found?.[0]
  return (
    <div class={styles.panel}>
      {found && found.length > 1 && <PanelTabs tabs={found.map(({ id, name }) => ({ key: id, label: name }))} active={from!.id} onChange={setChosen} />}
      {from
        ? <SourcePage key={from.id} from={from} />
        : error
          ? <PanelError message={error} onRetry={look} />
          : found
            ? <EmptyState icon="fa-download" title="Nothing to bring." hint="No other program with plugins, hooks or skills was found on this computer." />
            : <ListSkeleton rows={8} toolbar />}
    </div>
  )
}
