import type { KaminBridgeApi } from '@kamin/bridge-contracts/types'

declare global {
  interface Window {
    kaminBridge: KaminBridgeApi
  }
}

export function useBridge(): KaminBridgeApi {
  return window.kaminBridge
}
