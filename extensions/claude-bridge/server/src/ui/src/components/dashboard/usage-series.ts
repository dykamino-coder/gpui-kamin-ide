// What the usage chart shows for a period: its time slots, their labels and one line per person.
import { userColor } from '../../utils/user-colors'

export interface TimeSeriesPoint {
  userName: string
  /** Absent from older servers (= claude). */
  engine?: string
  period: string
  requests: number
  inputTokens: number
  outputTokens: number
}

export interface UserSeries {
  userName: string
  color: string
  /** One value for each slot. */
  values: number[]
}

export type UsagePeriod = 'daily' | 'weekly' | 'monthly' | 'yearly'

export const PERIODS: { key: UsagePeriod; label: string }[] = [
  { key: 'daily', label: 'Daily' },
  { key: 'weekly', label: 'Weekly' },
  { key: 'monthly', label: 'Monthly' },
  { key: 'yearly', label: 'Yearly' },
]

/** What the server is asked for: the size of a slot and how far back. */
export const USAGE_QUERY: Record<UsagePeriod, { period: string; days: number }> = {
  daily: { period: 'hour', days: 1 },
  weekly: { period: 'day', days: 7 },
  monthly: { period: 'day', days: 30 },
  // 12 monthly slots. 400 days, not 365, so that the first day of the oldest month is inside the query.
  yearly: { period: 'month', days: 400 },
}

const HOUR = 3_600_000
const DAY = 24 * HOUR
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The slots of a period, oldest first, named in UTC as the server names them. */
export function usageSlots(period: UsagePeriod, now = new Date()): string[] {
  // "2026-06-15T12:30:00.000Z" cut to the hour, the day or the month.
  const last = (count: number, step: number, length: number) =>
    Array.from({ length: count }, (_, i) =>
      new Date(now.getTime() - (count - 1 - i) * step).toISOString().slice(0, length).replace('T', ' '),
    )
  if (period === 'daily') return last(24, HOUR, 13)
  if (period === 'weekly') return last(7, DAY, 10)
  if (period === 'monthly') return last(30, DAY, 10)
  // By calendar month: months differ in length.
  return Array.from({ length: 12 }, (_, i) =>
    new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 11 + i, 1)).toISOString().slice(0, 7),
  )
}

/** An hour is shown in the reader's time; a day or a month is the server's UTC one, whatever the reader's zone. */
export function slotLabel(slot: string, period: UsagePeriod): string {
  if (period === 'daily') {
    return `${String(new Date(slot.replace(' ', 'T') + ':00:00Z').getHours()).padStart(2, '0')}:00`
  }
  if (period === 'weekly') return WEEKDAYS[new Date(slot + 'T00:00:00Z').getUTCDay()] || slot
  const [year, month, day] = slot.split('-') as [string, string, string]
  return `${MONTHS[Number(month) - 1]} ${period === 'yearly' ? `'${year.slice(2)}` : Number(day)}`
}

/** New tokens of each person in each slot: input and cache writes (the server leaves cache reads out) and output. */
export function usageSeries(points: TimeSeriesPoint[], slots: string[]): UserSeries[] {
  const people = new Map<string, Map<string, number>>()
  for (const point of points) {
    const slotsOf = people.get(point.userName) ?? new Map<string, number>()
    people.set(point.userName, slotsOf)
    slotsOf.set(point.period, (slotsOf.get(point.period) ?? 0) + point.inputTokens + point.outputTokens)
  }
  return [...people].map(([userName, values]) => ({
    userName,
    color: userColor(userName),
    values: slots.map((slot) => values.get(slot) ?? 0),
  }))
}
