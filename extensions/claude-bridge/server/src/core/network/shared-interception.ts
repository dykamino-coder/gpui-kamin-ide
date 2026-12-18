// The running shared engine proxy, read by the environment builder. Kept
// import-free so the environment does not depend on the proxy implementation.
export interface Interception {
  port: number
  caCertPath: string
}

let current: Interception | undefined

export function sharedInterception(): Interception | undefined {
  return current
}

export function setSharedInterception(value: Interception | undefined): void {
  current = value
}
