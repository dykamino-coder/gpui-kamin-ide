// The person's own skills, agents and commands that are off. Their files stay;
// the upload leaves them out, so no engine sees them until they are on again.
import { bridgeHome } from '../bridge-home'
import { changeOwn } from '../own-files'
import { readPluginJson } from '../plugins/json-file'

const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((one) => typeof one === 'string') : [])

/** By `<kind>/<place>`, for example `skill/tidy` or `command/git/undo`. */
export const switchedOff = (): ReadonlySet<string> =>
  new Set(strings(readPluginJson(bridgeHome().settings)?.disabledExtensions))

export function switchComponent(id: string, on: boolean) {
  return changeOwn('settings', settings => {
    const off = new Set(strings(settings.disabledExtensions))
    if (off.has(id) !== on) return false
    if (on) off.delete(id)
    else off.add(id)
    if (off.size) settings.disabledExtensions = [...off].sort()
    else delete settings.disabledExtensions
  })
}
