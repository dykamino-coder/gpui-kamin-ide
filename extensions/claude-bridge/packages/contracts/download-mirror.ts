// A mirror serves paths relative to the GitHub root. Enforce the same
// contract on the dashboard, at write time and on the installing desktop.
export function githubReleaseBase(value: unknown): string | null {
  if (value === null) return null
  const invalid = () => new Error('Use an HTTPS base URL without credentials, query, fragment or relative paths.')
  if (typeof value !== 'string') throw invalid()
  const base = value.trim()
  if (!base) return null
  if (base.length > 2048 || !/^https:\/\/[a-z0-9.-]+(?::\d{1,5})?(?:\/[a-z0-9._~-]+)*\/?$/i.test(base) ||
      base.split('/').some(part => part === '.' || part === '..')) throw invalid()
  try {
    const url = new URL(base)
    if (url.hostname.split('.').some(label => !label || label.startsWith('-') || label.endsWith('-'))) throw invalid()
    if (!url.pathname.endsWith('/')) url.pathname += '/'
    return url.href
  } catch {
    throw invalid()
  }
}
