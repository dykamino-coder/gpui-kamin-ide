import type { JSX } from 'preact'
import { useEffect, useState } from 'preact/hooks'
import type { ProgramQuestion } from '@kamin/bridge-contracts/program-question'
import { useBridge } from '../hooks/useBridge'
import { programDialog, tellDialog } from '../lib/program-question'
import { SourceOfferDialog, type SourceQuestion } from '../components/customize/sources/SourceOfferDialog'
import { PluginHookApprovalModal } from '../components/customize/hooks/PluginHookApprovalModal'
import type { PendingApproval } from '../components/customize/hooks/hook-approval-queue'
import { Tooltip } from '../components/overlays/Tooltip'

/** The shell keeps this page off screen until it has an actual question. */
export function ProgramDialog(): JSX.Element | null {
  const bridge = useBridge()
  const [question] = useState<ProgramQuestion>(() => JSON.parse(decodeURIComponent(programDialog!)))
  const [source, setSource] = useState<SourceQuestion>()
  const [hooks, setHooks] = useState<PendingApproval>()
  useEffect(() => {
    async function read(): Promise<void> {
      const { kind, id, requested } = question
      if (kind === 'hooks') {
        const pending = await bridge.hooksListPendingPluginApprovals(requested ? id : undefined)
        const owner = pending.find(item => item.pluginId === id && (requested || !item.later))
        if (owner) setHooks(owner)
        else tellDialog('done')
        return
      }
      const from = (await bridge.getSources()).find(item => item.id === id)
      if (!from) return tellDialog('failed')
      const offer = await bridge.getSourceOffer(from.id)
      if (offer.running) return tellDialog('done')
      const list = requested ? await bridge.listSource(from.id) : offer.list
      if (list) setSource({ from, list, fresh: !!offer.fresh })
      else tellDialog('done')
    }
    void read().catch(() => tellDialog('failed'))
  }, [bridge, question])

  return <>
    {source && <SourceOfferDialog {...source} choosing={question.requested} onClose={left => tellDialog('done', { left })} />}
    {hooks && <PluginHookApprovalModal requestedOnly initial={hooks} />}
    <Tooltip />
  </>
}
