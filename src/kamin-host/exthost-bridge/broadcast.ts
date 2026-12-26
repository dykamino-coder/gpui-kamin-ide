// Квитанция публикации webview проходит child → parent → получатель оболочки.
import type { RpcEndpoint } from "../rpc.js"
import { HOST_BROADCAST } from "./protocol.js"

export function childBroadcast(endpoint: RpcEndpoint): (channel: string, payload: unknown) => unknown {
  return (channel, payload) => {
    if (channel.startsWith("kamin:webview")) return endpoint.call<boolean>(HOST_BROADCAST, channel, payload)
    endpoint.emit(HOST_BROADCAST, { channel, payload })
  }
}

export function serveBroadcast(endpoint: RpcEndpoint, broadcast: (channel: string, payload: unknown) => unknown): void {
  endpoint.handle(HOST_BROADCAST, (channel, payload) => broadcast(channel as string, payload))
}
