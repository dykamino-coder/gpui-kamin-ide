import { useState, useEffect, useCallback, useRef } from 'preact/hooks'
import { useBridge } from './useBridge'
import { imageMime } from '@kamin/bridge-contracts/attachment-formats'
import { attachFolder, droppedFolder } from '../lib/attach-folder'
import { attachFiles } from '../lib/attach-files'
import { attachLinks } from '../lib/attach-links'
import { captureDraftOwner } from '../lib/draft-owner'
import { showToast } from '../signals/toasts'

import { droppedPaths, splitDroppedFolders } from '../lib/transfer-files'
import { isBrowserHost } from '../lib/webview-api'

export interface DragDropState {
  isDragging: boolean
}

export function useDragDrop(): DragDropState {
  const bridge = useBridge()
  const [isDragging, setIsDragging] = useState(false)
  const dragDepth = useRef(0)

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault()
    const dt = e.dataTransfer
    if (dt && dt.types.includes('Files')) {
      dt.dropEffect = 'copy'
      if (++dragDepth.current === 1) setIsDragging(true)
    }
  }, [])

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault()
    if (dragDepth.current && --dragDepth.current === 0) setIsDragging(false)
  }, [])

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleDrop = useCallback((e: DragEvent) => {
    e.preventDefault()
    dragDepth.current = 0
    setIsDragging(false)

    const dt = e.dataTransfer
    if (!dt) return
    // Both views of the drop are only readable before the event ends.
    const linked = isBrowserHost() ? undefined : droppedPaths(dt)
    const dirs: FileSystemDirectoryEntry[] = []
    const { files } = splitDroppedFolders(dt, dir => dirs.push(dir))
    if (!files.length && !dirs.length) {
      if (dt.types.includes('Files')) {
        showToast({ type: 'error', title: 'No readable files received', message: 'Try attaching the file with the paperclip.' })
      }
      return
    }
    const owner = captureDraftOwner()
    if (!owner) {
      showToast({ type: 'error', title: 'Open a chat before attaching files.' })
      return
    }
    if (linked) {
      attachLinks(linked.filter(item => item.folder || !imageMime(item.name)), owner)
      attachFiles(bridge, files.filter(file => imageMime(file.name)), owner)
      return
    }
    attachFiles(bridge, files, owner)
    for (const dir of dirs) attachFolder(bridge, droppedFolder(dir), owner)
  }, [bridge])

  useEffect(() => {
    document.addEventListener('dragenter', handleDragEnter)
    document.addEventListener('dragleave', handleDragLeave)
    document.addEventListener('dragover', handleDragOver)
    document.addEventListener('drop', handleDrop)
    return () => {
      document.removeEventListener('dragenter', handleDragEnter)
      document.removeEventListener('dragleave', handleDragLeave)
      document.removeEventListener('dragover', handleDragOver)
      document.removeEventListener('drop', handleDrop)
    }
  }, [handleDragEnter, handleDragLeave, handleDragOver, handleDrop])

  return { isDragging }
}
