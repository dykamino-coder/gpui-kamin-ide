// Shared by admission, durable storage and the WebSocket outbox.
export const MCP_RESULT_LIMITS = { count: 64, bytes: 16 * 1024 * 1024, frameBytes: 4 * 1024 * 1024, lifetimeMs: 120_000, retryMs: 1000 }
export const EXECUTOR_LIMITS = { bytes: 64 * 1024 * 1024, resultBytes: 512 * 1024 }
export const DURABLE_RESULT_BYTES = EXECUTOR_LIMITS.resultBytes - 4096
