import { useState, useEffect, useCallback } from 'preact/hooks'
import { useBridge } from './useBridge'
import { attachFiles } from '../lib/attach-files'
import { showToast } from '../signals/toasts'

/** Splits a drop into files and folders. A dropped folder arrives as a File
 *  with no bytes to read, so it is told apart by its entry and refused by name
 *  instead of failing the whole drop. */
export function splitDroppedFolders(dt: DataTransfer): { files: File[]; folders: string[] } {
  const files: File[] = []
  const folders: string[] = []
  const items = Array.from(dt.items ?? []).filter(item => item.kind === 'file')
  if (items.length === 0) return { files: Array.from(dt.files ?? []), folders }
  for (const item of items) {
    const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null
    const file = item.getAsFile()
    if (entry?.isDirectory) folders.push(entry.name || file?.name || 'folder')
    else if (file) files.push(file)
  }
  return { files, folders }
}

export interface DragDropState {
  isDragging: boolean
}

export function useDragDrop(): DragDropState {
  const bridge = useBridge()
  const [isDragging, setIsDragging] = useState(false)
  const [dragCounter, setDragCounter] = useState(0)

  const handleDragEnter = useCallback((e: DragEvent) => {
    e.preventDefault()
    const dt = e.dataTransfer
    if (dt && dt.types.includes('Files')) {
      setDragCounter(c => {
        const next = c + 1
        if (next === 1) setIsDragging(true)
        return next
      })
    }
  }, [])

  const handleDragLeave = useCallback((e: DragEvent) => {
    e.preventDefault()
    setDragCounter(c => {
      const next = Math.max(0, c - 1)
      if (next === 0) setIsDragging(false)
      return next
    })
  }, [])

  const handleDragOver = useCallback((e: DragEvent) => {
    e.preventDefault()
    if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'
  }, [])

  const handleDrop = useCallback(async (e: DragEvent) => {
    e.preventDefault()
    setDragCounter(0)
    setIsDragging(false)

    const dt = e.dataTransfer
    if (!dt) return
    const { files, folders } = splitDroppedFolders(dt)
    if (folders.length > 0) {
      showToast({
        type: 'error',
        title: folders.length === 1 ? `"${folders[0]}" is a folder` : `${folders.length} folders were not attached`,
        message: 'Only files can be attached. Drop the files inside the folder instead.',
      })
    }

    attachFiles(bridge, files)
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
