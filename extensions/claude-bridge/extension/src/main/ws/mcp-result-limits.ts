// Shared by admission, durable storage and the WebSocket outbox (@kamin/bridge-client/host).
export { MCP_RESULT_LIMITS } from '@kamin/bridge-client/host'
export const EXECUTOR_LIMITS = { bytes: 64 * 1024 * 1024, resultBytes: 512 * 1024 }
export const DURABLE_RESULT_BYTES = EXECUTOR_LIMITS.resultBytes - 4096
