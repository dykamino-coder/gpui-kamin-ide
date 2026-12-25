import type { ProxySettings } from '../../services/api-client'

const network = ['httpProxy', 'httpsProxy', 'noProxy', 'caCert'] as const
const editable = [...network, 'githubReleasesMirror', 'logLevel', 'maxRequests'] as const

export function networkChanged(before: ProxySettings, after: ProxySettings): boolean {
  return network.some((key) => before[key] !== after[key])
}

export function changedSettings(base: ProxySettings, form: ProxySettings): Partial<ProxySettings> {
  return Object.fromEntries(editable.filter((key) => form[key] !== base[key]).map((key) => [key, form[key]]))
}

// Reset touches the entire form. Network settings are reviewed together so
// different tabs cannot silently combine two proxy configurations.
export function hasConflict(
  base: ProxySettings,
  current: ProxySettings,
  patch: Partial<ProxySettings> | null,
): boolean {
  if (patch && network.some((key) => key in patch) && networkChanged(base, current)) return true
  return editable.some((key) => (!patch || key in patch) && base[key] !== current[key])
}
