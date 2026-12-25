// How the statistics cards and the sessions list write numbers and names.

export function fmtNum(n: number): string {
  if (n >= 1_000_000) return (n / 1_000_000).toFixed(1).replace(/\.0$/, '') + 'M'
  if (n >= 1_000) return (n / 1_000).toFixed(1).replace(/\.0$/, '') + 'K'
  return n.toLocaleString()
}

export function fmtHour(h: number | null): string {
  if (h == null) return '—'
  return `${String(h).padStart(2, '0')}:00`
}

export function shortModel(m: string | null): string {
  if (!m) return '—'
  const match = m.match(/claude-(opus|sonnet|haiku|fable|mythos)-(\d+)-?(\d+)?/i)
  if (match) {
    const family = match[1]!.charAt(0).toUpperCase() + match[1]!.slice(1).toLowerCase()
    const ver = match[3] ? `${match[2]}.${match[3]}` : match[2]
    return `${family} ${ver}`
  }
  return m
}

/** The last three names of a chat's folder: the real path, or, for an old chat,
 *  the transcript folder's name, where the CLI wrote each separator as "-". */
export function folderName(folder: string | null): string {
  if (!folder) return '—'
  const names = /[\\/]/.test(folder)
    ? folder.split(/[\\/]+/).filter(Boolean)
    : folder.split('-').filter((name) => name && !/^[0-9a-f]{8,}$/i.test(name))
  return names.slice(-3).join('/') || folder
}
