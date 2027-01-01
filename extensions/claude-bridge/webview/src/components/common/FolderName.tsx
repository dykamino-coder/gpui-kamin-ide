import type { ComponentChildren } from 'preact'

/** A folder is called by its name, as its chat is; the whole path is one hover away. */
export function FolderName({ path, name }: { path: string; name?: string }) {
  return <span class="folder-name" data-tooltip={path}>{name ?? path.split(/[\\/]/).filter(Boolean).at(-1) ?? path}</span>
}

/** The folders a notice names, called by their names. */
export function withFolders(text: string, folders: readonly string[]): ComponentChildren {
  // A folder can lie in another one the text names too: the longer path is taken first.
  const folder = [...folders].sort((a, b) => b.length - a.length).find(path => text.includes(path))
  if (!folder) return text
  const at = text.indexOf(folder)
  return <>{withFolders(text.slice(0, at), folders)}<FolderName path={folder} />{withFolders(text.slice(at + folder.length), folders)}</>
}
