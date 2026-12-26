import type { JSX } from 'preact'
import { useState, useEffect, useRef } from 'preact/hooks'
import { useBridge } from '../../../hooks/useBridge'
import { ListSkeleton } from '../../ui/ListSkeleton'
import { PanelError } from '../../ui/PanelError'
import type { SkillItem } from '../../../signals/customize'
import { ThreeColumnPanel } from '../shared/ThreeColumnPanel'
import { ThreeColumnList } from '../shared/ThreeColumnList'
import { ThreeColumnDetail } from '../shared/ThreeColumnDetail'
import { ThreeColumnListFooter } from '../shared/ThreeColumnListFooter'
import { SkillsList } from './SkillsList'
import { SkillDetail } from './SkillDetail'
import { DetailEmpty } from '../shared/DetailEmpty'
import { AddSkillForm } from './AddSkillForm'
import { errorText, ownErrors } from '../../../lib/own-errors'

type DetailView = { kind: 'add' } | { kind: 'detail'; path: string } | null

export function SkillsPanel(): JSX.Element {
  const bridge = useBridge()
  const [skills, setSkills] = useState<SkillItem[]>([])
  const [filter, setFilter] = useState('')
  const [view, setView] = useState<DetailView>(null)
  const selectedPath = view?.kind === 'detail' ? view.path : null
  // `loading` distinguishes the cold-open fetch from a genuinely empty install
  // (the list would otherwise show "No skills found" while still loading).
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  const generation = useRef(0)
  async function refresh(): Promise<void> {
    const request = ++generation.current
    setLoadError(null)
    try {
      const list = await ownErrors(bridge).listSkills()
      if (request !== generation.current) return
      setSkills(list)
    } catch (error) {
      if (request === generation.current) setLoadError(errorText(error))
    } finally {
      if (request === generation.current) setLoading(false)
    }
  }

  useEffect(() => {
    // The host already caches by project. A persisted copy has no workspace identity.
    void refresh()
    return () => { generation.current++ }
  }, [bridge])

  function finishMutation(): void {
    // A save or delete may finish after the user opened a different card.
    setView(current => current === view ? null : current)
    void refresh()
  }

  const selectedSkill = skills.find((s) => s.path === selectedPath) ?? null

  return (
    <ThreeColumnPanel>
      <ThreeColumnList
        title="Skills"
        searchValue={filter}
        onSearchChange={setFilter}
        searchPlaceholder="Search skills..."
        footer={
          <ThreeColumnListFooter label="New skill" onClick={() => setView({ kind: 'add' })} />
        }
      >
        {loadError && <PanelError message={loadError} kept={skills.length > 0} onRetry={() => { setLoading(true); void refresh() }} />}
        {loading && skills.length === 0 ? (
          <ListSkeleton rows={7} />
        ) : (!loadError || skills.length > 0) && (
          <SkillsList
            skills={skills}
            filter={filter}
            selectedPath={selectedPath}
            onSelect={path => setView({ kind: 'detail', path })}
          />
        )}
      </ThreeColumnList>

      <ThreeColumnDetail>
        {!view && <DetailEmpty text="Select a skill to view details" />}
        {view?.kind === 'detail' && selectedSkill && (
          <SkillDetail key={selectedSkill.path} skill={selectedSkill} onDeleted={finishMutation} />
        )}
        {view?.kind === 'add' && (
          <AddSkillForm onCancel={() => setView(null)} onSaved={finishMutation} />
        )}
      </ThreeColumnDetail>
    </ThreeColumnPanel>
  )
}
