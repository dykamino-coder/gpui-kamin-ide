// Keep distinct observations ordered even when they complete in one millisecond.
let last = 0
export function observationTime(): string {
  last = Math.max(Date.now(), last + 1)
  return new Date(last).toISOString()
}
