import { useCallback } from 'preact/hooks'
import { useBridge } from './useBridge'
import { splitDroppedFolders } from '../lib/transfer-files'
import { attachFiles } from '../lib/attach-files'

export interface ClipboardPasteHandlers { onPaste: (e: ClipboardEvent) => void }
export function useClipboardPaste(): ClipboardPasteHandlers {
  const bridge = useBridge()
  const onPaste = useCallback((e: ClipboardEvent) => {
    if (!e.clipboardData) return
    const { files } = splitDroppedFolders(e.clipboardData)
    if (!files.length) return
    e.preventDefault()
    attachFiles(bridge, files)
  }, [bridge])
  return { onPaste }
}
