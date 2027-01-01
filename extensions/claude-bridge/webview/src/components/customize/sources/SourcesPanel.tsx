import type { JSX } from 'preact'
import { useState } from 'preact/hooks'
import type { SourceInfo } from '@kamin/bridge-contracts/extension-source'
import { useBridge } from '../../../hooks/useBridge'
import { useLongWait } from '../../../lib/wait-clock'
import { useShownRead } from '../../../lib/page-shown'
import { Button } from '../../ui/Button'
import { EmptyState } from '../../ui/EmptyState'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import { PanelTabs } from '../../ui/PanelTabs'
import { SourcePicker } from './SourcePicker'
import { SourceTransferBar } from './SourceTransferBar'
import { useSource } from './useSource'
import styles from './Sources.module.css'
import { errorText } from '../../../lib/own-errors'

/** What a person has in one program and may bring into Bridge. */
function SourcePage({ from }: { from: SourceInfo }): JSX.Element {
  const view = useSource(from)
  const { list, items, error, loading, load } = view
  const slow = useLongWait(loading)
  const busy = loading || !!view.progress

  // KaminIDE keeps the page alive while it is not shown: only a shown one reads the folder.
  useShownRead(load, [load])

  return (
    <>
      <div class={styles.top}>
        <div class={styles.title}>
          <h2>Bring from {from.name}</h2>
          <Button icon={slow && !!list ? 'fa-spinner fa-spin' : 'fa-rotate'} disabled={busy} onClick={() => void load()}>Reload</Button>
        </div>
        <p>KBridge copies your selection to ~/.kbridge. Your originals stay in {from.folder}.</p>
      </div>
      {error
        ? <PanelError message={error} onRetry={() => void load()} />
        : !list
          ? slow && <ListSkeleton rows={8} toolbar />
          : items.length === 0 && list.unreadable.length === 0
            ? <EmptyState icon="fa-download" title="Nothing to bring." hint={`There are no plugins, hooks, skills or connectors in ${from.folder}.`} />
            : <SourcePicker view={view} />}
      {list && (items.length > 0 || view.result || view.uncertain) && <SourceTransferBar view={view} onBring={() => void view.take(view.keys)} />}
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
      (failure: unknown) => setError(errorText(failure)),
    )
  }
  useShownRead(look, [bridge])

  const slow = useLongWait(!found && !error)
  const from = found?.find(({ id }) => id === chosen) ?? found?.[0]
  return (
    <div class={styles.panel}>
      {found && found.length > 1 && <PanelTabs label="Import source" tabs={found.map(({ id, name }) => ({ key: id, label: name }))} active={from!.id} onChange={setChosen} />}
      {from
        ? <SourcePage key={from.id} from={from} />
        : error
          ? <PanelError message={error} onRetry={look} />
          : found
            ? <EmptyState icon="fa-download" title="Nothing to bring." hint="No other program with plugins, hooks or skills was found on this computer." />
            : slow && <ListSkeleton rows={8} toolbar />}
    </div>
  )
}
