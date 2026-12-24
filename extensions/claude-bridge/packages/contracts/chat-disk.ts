export interface ChatDisk {
  byEngine: Record<string, number>
  sharedBytes: number
  totalBytes: number
  partial: boolean
  estimated: boolean
  measuredAt: string
  volume: { availableBytes: number; totalBytes: number } | null
}
