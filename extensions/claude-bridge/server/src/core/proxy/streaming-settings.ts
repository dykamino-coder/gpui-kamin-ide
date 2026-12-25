// ============================================================================
// Per-token streaming settings — read/write through DuckDB user_token_settings.
// In-memory cache with 60s TTL. WS push notifies bridge consumers on PUT so
// new PTY-spawns pick up the latest values without restart.
// ============================================================================

import { warnLog } from '../logging'
import { getDb } from '../stats/database/lifecycle'
import { ReadCache } from '../utils/read-cache'

export interface StreamingSettings {
  enabled: boolean
  showSideQuests: boolean
  showThinkingStream: boolean
}

// On, as the answers of the other engines are. A person switches it off in the
// settings, a server with OCB_STREAMING_DEFAULT=disabled.
export const DEFAULT_STREAMING_SETTINGS: StreamingSettings = {
  enabled: process.env.OCB_STREAMING_DEFAULT !== 'disabled',
  showSideQuests: false,
  showThinkingStream: true,
}

const cache = new ReadCache<StreamingSettings>(60_000)

export async function getStreamingSettings(tokenId: string): Promise<StreamingSettings> {
  try {
    return await cache.get(tokenId, async () => {
      const db = await getDb()
      const [row] = (
        await db.runAndReadAll(
          `SELECT streaming_enabled, show_side_quests, show_thinking_stream
         FROM user_token_settings WHERE token_id = ?`,
          [tokenId],
        )
      ).getRowObjects()
      if (!row) return { ...DEFAULT_STREAMING_SETTINGS }
      return {
        enabled: !!row.streaming_enabled,
        showSideQuests: !!row.show_side_quests,
        showThinkingStream: !!row.show_thinking_stream,
      }
    })
  } catch (error) {
    warnLog('Streaming settings could not be read, using the defaults', { error: String(error) })
    return { ...DEFAULT_STREAMING_SETTINGS }
  }
}

export async function setStreamingSettings(tokenId: string, settings: StreamingSettings): Promise<void> {
  const db = await getDb()
  const now = new Date().toISOString()
  await db.run(
    `INSERT INTO user_token_settings
       (token_id, streaming_enabled, show_side_quests, show_thinking_stream, updated_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT (token_id) DO UPDATE SET
       streaming_enabled = excluded.streaming_enabled,
       show_side_quests = excluded.show_side_quests,
       show_thinking_stream = excluded.show_thinking_stream,
       updated_at = excluded.updated_at`,
    [tokenId, settings.enabled, settings.showSideQuests, settings.showThinkingStream, now],
  )
  cache.set(tokenId, { ...settings })
}

export function invalidateStreamingSettingsCache(tokenId?: string): void {
  cache.forget(tokenId)
}
