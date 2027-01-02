import { createHash } from 'node:crypto'

const DAY_MS = 24 * 60 * 60 * 1000
const LAGOS_OFFSET_MS = 60 * 60 * 1000
const LAGOS_TIME_ZONE = 'Africa/Lagos'

export type GameweekWindow = { startsAt: string; endsAt: string }

function lagosDateParts(date: Date): [number, number, number] {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: LAGOS_TIME_ZONE, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date)
  const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value)
  return [pick('year'), pick('month'), pick('day')]
}

// Gameweeks run Monday 00:00 to Sunday 23:59:59 in Lagos (UTC+1, no DST), matching the existing schedule.
export function gameweekWindowForDate(value: string | Date): GameweekWindow | null {
  const date = value instanceof Date ? value : new Date(value)
  if (Number.isNaN(date.getTime())) return null
  const [year, month, day] = lagosDateParts(date)
  const localMidnightUtcMs = Date.UTC(year, month - 1, day) - LAGOS_OFFSET_MS
  const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay()
  const daysSinceMonday = (weekday + 6) % 7
  const startsAtMs = localMidnightUtcMs - daysSinceMonday * DAY_MS
  return {
    startsAt: new Date(startsAtMs).toISOString(),
    endsAt: new Date(startsAtMs + 7 * DAY_MS - 1000).toISOString(),
  }
}

// A stable id makes concurrent auto-provisioning of the same week idempotent without a unique index.
export function gameweekIdForStartsAt(startsAt: string): string {
  const hex = createHash('sha256').update(`freebets:gameweek:${startsAt}`).digest('hex')
  const variant = ((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16).padStart(2, '0')
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${variant}${hex.slice(18, 20)}-${hex.slice(20, 32)}`
}
