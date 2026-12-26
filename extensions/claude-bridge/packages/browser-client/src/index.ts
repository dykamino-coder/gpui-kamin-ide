// @kaminide/bridge-browser-client: framework-agnostic browser client of a Kamin
// Bridge workspace host. Preview rendering lives in the ./preview entry.
export { createBridgeClient } from './client'
export type { BridgeClient, BridgeClientOptions, WorkspaceSnapshot } from './api'
export { createBrowserSocket, type BridgeSocket, type BridgeSocketLike, type BridgeSocketOptions, type ConnectionState, type HostPort } from './socket'
export type { HostBase } from './address'
export { createBridgeTransport, type BridgeTransport, type Dispose, type EventCallback } from './transport'
export type { ExtensionFile, ExtensionFiles, InstallProgress } from './extension-files'
export type { InstallOptions, InstallSource } from './extensions'
export type * from './types'
