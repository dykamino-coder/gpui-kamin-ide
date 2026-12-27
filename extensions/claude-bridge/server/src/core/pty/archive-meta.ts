export interface ArchiveMeta {
  /** `~/.claude/projects/<slug>/` the transcript was taken from — restoring
   *  needs it, because the slug is what ties the file to its settingsDir. */
  slug: string
  bytes: number
  archivedAt: string
  /** Generation identity of the archived tip: head hash and the live file's
   *  mtime when it was copied. Absent in archives written before versioning. */
  head?: string
  mtimeMs?: number
  /** Of the `bytes` archived. The live file still begins with them: it only grew. */
  sha256?: string
}

export function parseArchiveMeta(text: string) {
  // Without trustworthy metadata the tip is a version, never an append base.
  let raw: Partial<ArchiveMeta>
  try {
    raw = JSON.parse(text)
  } catch {
    return null
  }
  if (
    !raw ||
    typeof raw.slug !== 'string' ||
    !raw.slug ||
    /[/\\]/.test(raw.slug) ||
    raw.slug === '..' ||
    raw.slug === '.'
  )
    return null
  return { slug: raw.slug, meta: verifiedMeta(raw, raw.slug) }
}

function verifiedMeta(raw: Partial<ArchiveMeta>, slug: string): ArchiveMeta | null {
  if (
    !Number.isSafeInteger(raw.bytes) ||
    Number(raw.bytes) <= 0 ||
    typeof raw.archivedAt !== 'string' ||
    !Number.isFinite(Date.parse(raw.archivedAt)) ||
    (raw.sha256 !== undefined && (typeof raw.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.sha256)))
  )
    return null
  return {
    slug,
    bytes: Number(raw.bytes) || 0,
    archivedAt: String(raw.archivedAt ?? ''),
    ...(typeof raw.head === 'string' ? { head: raw.head } : {}),
    ...(typeof raw.mtimeMs === 'number' ? { mtimeMs: raw.mtimeMs } : {}),
    ...(raw.sha256 === undefined ? {} : { sha256: typeof raw.sha256 === 'string' ? raw.sha256 : '' }),
  }
}
