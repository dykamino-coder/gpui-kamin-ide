import fs from 'fs'

/** The last failure told of each file: a list is read again on every visit. */
const told = new Map<string, string>()

/** A plugin's or marketplace's JSON file, or null. A missing file is an ordinary
 *  answer; one that is there and cannot be read is named in Customize > Logs, as
 *  its plugin otherwise only looks empty. */
export function readPluginJson(file: string | undefined): any {
  if (!file) return null
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf-8').replace(/^\uFEFF/, ''))
    told.delete(file)
    return value
  } catch (error) {
    if (['ENOENT', 'ENOTDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) return null
    // The parser quotes the file, and a settings file may hold secrets.
    const reason = error instanceof SyntaxError ? 'it is not valid JSON' : (error as NodeJS.ErrnoException).code ?? 'unknown error'
    if (told.get(file) !== reason) {
      told.set(file, reason)
      console.warn(`[plugins] ${file} cannot be read: ${reason}`)
    }
    return null
  }
}
