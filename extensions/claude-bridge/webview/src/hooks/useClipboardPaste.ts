import { useCallback } from 'preact/hooks'
import { useBridge } from './useBridge'
import { splitDroppedFolders } from '../lib/transfer-files'
import { imageMime } from '@kamin/bridge-contracts/attachment-formats'
import { attachFiles } from '../lib/attach-files'
import { attachLinks } from '../lib/attach-links'
import { captureDraftOwner, startDraftOperation } from '../lib/draft-owner'
import { copiedPaths } from '../lib/transfer-files'
import { ownErrors } from '../lib/own-errors'
import { isBrowserHost } from '../lib/webview-api'

export interface ClipboardPasteHandlers { onPaste: (e: ClipboardEvent) => void }
export function useClipboardPaste(): ClipboardPasteHandlers {
  const bridge = useBridge()
  const onPaste = useCallback((e: ClipboardEvent) => {
    if (!e.clipboardData) return
    const { files, folders } = splitDroppedFolders(e.clipboardData)
    const native = !isBrowserHost()
    if (!files.length && !(native && folders.length)) return
    e.preventDefault()
    const documents = files.filter(file => !imageMime(file.name))
    const owner = captureDraftOwner()
    if (!native || !owner || (!documents.length && !folders.length)) { attachFiles(bridge, files, owner); return }
    // The draft waits for this from the start: a message sent meanwhile does
    // not leave without the files.
    startDraftOperation(owner, documents[0]?.name ?? folders[0]!, async () => {
      // Without the paths the files themselves are attached.
      const linked = copiedPaths(await ownErrors(bridge).readClipboardFiles().catch(() => []), files, folders)
      if (linked) attachLinks(linked.filter(item => item.folder || !imageMime(item.name)), owner)
      attachFiles(bridge, linked ? files.filter(file => imageMime(file.name)) : files, owner)
      return {}
    })
  }, [bridge])
  return { onPaste }
}
