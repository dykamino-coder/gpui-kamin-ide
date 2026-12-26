/** The last three names of a chat's folder: the real path, or, for an old chat,
 *  the transcript folder's name, where the CLI wrote each separator as "-". */
export function folderName(folder: string | null): string {
  if (!folder) return '—'
  const names = /[\\/]/.test(folder)
    ? folder.split(/[\\/]+/).filter(Boolean)
    : folder.split('-').filter((name) => name && !/^[0-9a-f]{8,}$/i.test(name))
  return names.slice(-3).join('/') || folder
}
