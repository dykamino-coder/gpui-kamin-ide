import field from '@kamin/bridge-ui/Field.module.css'
import { TextInput } from '../../ui/Field'
import type { JSX } from 'preact'
import { useEffect, useRef } from 'preact/hooks'
import type { SourceItem } from '@kamin/bridge-contracts/extension-source'
import { EmptyState } from '../../ui/EmptyState'
import { PanelTabs } from '../../ui/PanelTabs'
import { SourceRow } from './SourceRow'
import { canBring, count, found, GROUPS, inFilter, replacesNothing, type SourceFilter } from './source-choice'
import type { SourceView } from './useSource'
import styles from './Sources.module.css'

type Group = (typeof GROUPS)[number] & { items: SourceItem[] }

function GroupHead({ group, view, busy }: { group: Group; view: SourceView; busy: boolean }): JSX.Element {
  const keys = group.items.filter(replacesNothing).map(({ key }) => key)
  const chosen = keys.filter(key => view.chosen.has(key) || view.needed.has(key)).length
  const all = keys.length > 0 && chosen === keys.length
  return (
    <label class={styles.head}>
      {group.items.some(canBring)
        ? <input
            type="checkbox"
            class={field.checkbox}
            checked={all}
            ref={(box) => { if (box) box.indeterminate = chosen > 0 && !all }}
            disabled={busy || keys.length === 0}
            onChange={() => view.choose(keys, !all)}
          />
        : <i class={`fas fa-check ${styles.mark}`} aria-hidden="true" />}
      <i class={`fas ${group.icon}`} aria-hidden="true" />
      <span>{group.title}</span>
      <span class={styles.size}>{group.items.length}</span>
    </label>
  )
}

/** Everything a source has, by groups, to choose from. */
export function SourcePicker({ view }: { view: SourceView }): JSX.Element {
  const { items, list, from, filter, setFilter, query, setQuery, shown } = view
  const rows = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!shown) return
    const row = [...rows.current!.querySelectorAll<HTMLElement>('[data-source-item]')].find(({ dataset }) => dataset.sourceItem === shown.key)
    row?.scrollIntoView?.({ block: 'center' })
    row?.querySelector<HTMLElement>('input, button')?.focus({ preventScroll: true })
  }, [shown])
  const busy = !!view.progress
  const size = (one: SourceFilter) => items.filter(item => inFilter(item, one)).length
  const groups = GROUPS.map(group => ({
    ...group, items: items.filter(item => item.kind === group.kind && inFilter(item, filter) && found(item, query)),
  })).filter(group => group.items.length > 0)

  return (
    <>
      <div class={styles.tools}>
        <PanelTabs label="Filter by change"
          tabs={[{ key: 'all', label: 'All', count: items.length }, { key: 'new', label: 'New', count: size('new') }, { key: 'changed', label: 'Changed', count: size('changed') }]}
          active={filter}
          onChange={setFilter}
        />
        <TextInput compact type="search" class={styles.search} placeholder="Search…" aria-label="Search things to bring" value={query}
          onInput={event => setQuery(event.currentTarget.value)} />
      </div>
      <div ref={rows} class={styles.list} data-source-list>
        {list?.unreadable.map(({ file, error }) => (
          <div key={file} class={styles.warning} role="alert">
            <i class="fas fa-triangle-exclamation" aria-hidden="true" />
            <span>{file} could not be read, so what is in it is not listed: {error}</span>
          </div>
        ))}
        {groups.length === 0 && <EmptyState title={query ? 'Nothing found.' : filter === 'new' ? 'Nothing new.' : 'Nothing changed.'} />}
        {groups.map(group => (
          <section key={group.kind} aria-label={`${group.title}, ${count(group.items.length, 'item')}`}>
            <GroupHead group={group} view={view} busy={busy} />
            {group.items.map(item => (
              <SourceRow
                key={item.key}
                item={item}
                from={from}
                chosen={view.chosen.has(item.key)}
                needs={view.needed.get(item.key)}
                busy={busy}
                refused={view.refused?.key === item.key ? view.refused.error : undefined}
                onChoose={on => view.choose([item.key], on)}
                onLeave={() => void view.leave(item.key)}
              />
            ))}
          </section>
        ))}
        {!query && filter === 'all' && !!list?.stays?.length && (
          <p class={styles.stays}>Stays only in {from.name}: {list.stays.join('; ')}.</p>
        )}
      </div>
    </>
  )
}
