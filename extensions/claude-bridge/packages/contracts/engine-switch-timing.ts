export interface EngineSwitchTiming {
  prepareMs: number
  startMs: number
  deliveryMs?: number
  /** Included in deliveryMs when the driver reports native history timing. */
  nativePrepareMs?: number
  nativeReadMs?: number
  nativeIndexMs?: number
  /** Wall time through native RPC completion, including any timeout recovery. */
  nativeWriteMs?: number
  nativeDispatchMs?: number
  nativeAckMs?: number
  nativeRecoveryMs?: number
  settleMs?: number
  finishMs?: number
  retireMs?: number
  tailMs?: number
  totalMs?: number
  contextBytes?: number
}

// Forward only known numeric fields, including timings from older servers.
export function switchTimingFields(value?: EngineSwitchTiming): { engineSwitch?: EngineSwitchTiming } {
  const valid = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0
  if (!value || !valid(value.prepareMs) || !valid(value.startMs)) return {}
  const timing: EngineSwitchTiming = { prepareMs: value.prepareMs, startMs: value.startMs }
  for (const k of ['deliveryMs', 'nativePrepareMs', 'nativeReadMs', 'nativeIndexMs', 'nativeWriteMs', 'nativeDispatchMs', 'nativeAckMs', 'nativeRecoveryMs', 'settleMs', 'retireMs', 'tailMs', 'finishMs', 'totalMs', 'contextBytes'] as const) {
    if (valid(value[k])) timing[k] = value[k]
  }
  return { engineSwitch: timing }
}
