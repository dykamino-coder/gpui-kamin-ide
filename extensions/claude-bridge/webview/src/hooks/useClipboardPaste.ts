import { useCallback } from 'preact/hooks'
import { useBridge } from './useBridge'
import { attachFiles } from '../lib/attach-files'

export interface ClipboardPasteHandlers { onPaste: (e: ClipboardEvent) => void }
export function useClipboardPaste(): ClipboardPasteHandlers {
  const bridge = useBridge()
  const onPaste = useCallback((e: ClipboardEvent) => {
    const files = Array.from(e.clipboardData?.items ?? [])
      .filter(item => item.kind === 'file').map(item => item.getAsFile()).filter((file): file is File => !!file)
    if (!files.length) return
    e.preventDefault()
    attachFiles(bridge, files)
  }, [bridge])
  return { onPaste }
}
