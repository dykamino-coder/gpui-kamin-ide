import type { LinkedItem } from './attach-links'

export type TransferFile = File | FileSystemFileEntry

/** The dropped files and folders by their own paths, or nothing when the drop
 *  does not name them. A page's File has no path, so KaminIDE's shell adds the
 *  paths as text: one line for each item, in the same order. A drop from
 *  elsewhere can carry any text, so every line must name its item. */
export function droppedPaths(dt: DataTransfer): LinkedItem[] | undefined {
  const items = Array.from(dt.items ?? []).filter(item => item.kind === 'file')
  const lines = dt.getData?.('text/plain').split(/\r?\n/) ?? []
  if (!items.length || lines.length !== items.length) return
  const dropped: LinkedItem[] = []
  for (const [index, item] of items.entries()) {
    const entry = item.webkitGetAsEntry?.()
    const path = lines[index]!
    const name = path.split(/[\\/]/).filter(Boolean).pop()
    // A whole drive has no name of its own.
    if (!entry || !name || !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(path) || (entry.name && entry.name !== name)) return
    dropped.push({ path, name, folder: entry.isDirectory })
  }
  return dropped
}

/** The pasted files and folders by the paths on the clipboard, or nothing when
 *  these are not the same items: the clipboard may have changed meanwhile. */
export function copiedPaths(paths: readonly string[], files: readonly TransferFile[], folders: readonly string[]): LinkedItem[] | undefined {
  const linked = paths.map(path => {
    const name = path.split(/[\\/]/).filter(Boolean).pop() ?? path
    return { path, name, folder: folders.includes(name) }
  })
  const pasted = [...files.map(file => file.name), ...folders].sort()
  const named = linked.map(item => item.name).sort()
  return pasted.length === named.length && pasted.every((name, i) => name === named[i]) ? linked : undefined
}

/** Splits a drop into files and folders. A dropped folder arrives as a File
 *  with no bytes to read. Capture its entry before the drop event ends. */
export function splitDroppedFolders(dt: DataTransfer, collect?: (dir: FileSystemDirectoryEntry) => void): { files: TransferFile[]; folders: string[] } {
  const files: TransferFile[] = []
  const folders: string[] = []
  const items = Array.from(dt.items ?? []).filter(item => item.kind === 'file')
  // FileList is available only during drop. Some native providers expose
  // files there even when the optional entry API or getAsFile fails.
  const list = Array.from(dt.files ?? [])
  if (!items.length) return { files: list, folders }
  const directoryFiles = new Set<File>()
  let aligned = list.length === items.length
  for (const [index, item] of items.entries()) {
    let entry: FileSystemEntry | null = null
    try { entry = item.webkitGetAsEntry?.() } catch { /* no filesystem entry */ }
    const listed = list[index]
    let direct: File | undefined
    if (entry?.isDirectory || !aligned || !entry?.name || entry.name !== listed?.name) {
      try { direct = item.getAsFile() ?? undefined } catch { /* unavailable item */ }
    }
    // Chromium can report 4096 bytes for a Linux directory. Its File object,
    // when available, distinguishes it from an ordinary file of the same name.
    const name = direct?.name || entry?.name
    if (name && name !== listed?.name) aligned = false
    if (entry?.isDirectory) {
      const folder = entry.name || name || listed?.name || 'folder'
      folders.push(folder)
      if (direct) {
        directoryFiles.add(direct)
        if (direct !== listed) aligned = false
      }
      collect?.(entry as FileSystemDirectoryEntry)
      continue
    }
    const file = aligned ? listed : direct
    if (file) files.push(file)
    else if (entry?.isFile && typeof (entry as FileSystemFileEntry).file === 'function')
      files.push(entry as FileSystemFileEntry)
  }
  if (list.length && !aligned) {
    // Either native view may be partial. Match occurrences, not just distinct
    // names: a selection may contain the same basename from different folders.
    const directories = new Set(folders)
    const identified = new Set<string>()
    const nativeNames = new Set<string>()
    for (const handle of directoryFiles) nativeNames.add(handle.name)
    for (const file of list) if (directoryFiles.has(file)) identified.add(file.name)
    const recovered: TransferFile[] = list.filter(file => {
      if (directoryFiles.has(file)) return false
      if (!directories.has(file.name) || identified.has(file.name)) return true
      // Some providers supply a distinct empty placeholder instead of the handle.
      return nativeNames.has(file.name) && file.size > 0
    })
    // Reserve exact matches before comparing names. Otherwise a missing
    // namesake can consume the later file's slot and duplicate its bytes.
    const identities = new Map<TransferFile, number>()
    for (const file of recovered) identities.set(file, (identities.get(file) ?? 0) + 1)
    const unmatched = files.filter(file => {
      const count = identities.get(file) ?? 0
      if (!count) return true
      identities.set(file, count - 1)
      return false
    })
    const counts = new Map<string, number>()
    for (const [file, count] of identities) if (count) counts.set(file.name, (counts.get(file.name) ?? 0) + count)
    for (const file of unmatched) {
      const count = counts.get(file.name) ?? 0
      if (count) counts.set(file.name, count - 1)
      else recovered.push(file)
    }
    return { files: recovered, folders }
  }
  return { files, folders }
}
