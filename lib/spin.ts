export const PRIZE_SEGMENTS = [0, 2, 4, 6] as const
export const TRY_AGAIN_SEGMENTS = [1, 3, 5, 7] as const

export const AGE_ELIGIBILITY_REASON = 'Age verification required: 18+ status must be verified before spinning for prizes.'

// `public.profiles` has no verified age or date-of-birth record, and a UI notice is not an
// access control, so monetary prize spins fail closed until a server-verified mechanism is
// wired in here.
export const AGE_ELIGIBILITY_VERIFIED = false

export function isAgeEligibleForMonetaryPrize(): boolean {
  return AGE_ELIGIBILITY_VERIFIED
}

export function isSpinEventStarted(startsAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (!startsAt) return false
  const startsMs = new Date(startsAt).getTime()
  if (Number.isNaN(startsMs)) return false
  return startsMs <= nowMs
}

export function isSpinEventEnded(endsAt: string | null | undefined, nowMs: number = Date.now()): boolean {
  if (endsAt === null || endsAt === undefined) return false
  const endsMs = new Date(endsAt).getTime()
  if (Number.isNaN(endsMs)) return true
  return endsMs <= nowMs
}

export function countdown(target: string | null | undefined, nowMs: number = Date.now()): string {
  const targetMs = target ? new Date(target).getTime() : NaN
  if (Number.isNaN(targetMs)) return 'soon'
  const seconds = Math.max(0, Math.ceil((targetMs - nowMs) / 1000))
  const days = Math.floor(seconds / 86400)
  const hours = Math.floor((seconds % 86400) / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  return days ? `${days}d ${hours}h` : hours ? `${hours}h ${minutes}m` : `${minutes}m`
}

export type SpinOutcome = 'win' | 'try-again'

export type ParsedSpinRpcResult =
  | { ok: true; outcome: SpinOutcome; amountNaira: number; winnerNumber: number | null; notifyEmail: boolean }
  | { ok: false; error: string; status: number }

type RpcPayload = Record<string, unknown>
const isRecord = (value: unknown): value is RpcPayload => typeof value === 'object' && value !== null && !Array.isArray(value)
const UNCONFIRMED_SPIN_ERROR = 'Unable to spin'

function extractPayload(raw: unknown): RpcPayload | null {
  if (Array.isArray(raw)) return raw.find(isRecord) ?? null
  return isRecord(raw) ? raw : null
}

function optionalInteger(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : null
}

// `spin_user` signals failures with a JSON `error` field instead of raising, so any error
// payload must be surfaced as a failed spin and never mapped to a losing outcome.
export function parseSpinRpcResult(data: unknown): ParsedSpinRpcResult {
  const payload = extractPayload(data)
  if (!payload) return { ok: false, error: UNCONFIRMED_SPIN_ERROR, status: 502 }

  const rejection = typeof payload.error === 'string' ? payload.error.trim() : ''
  if (rejection) {
    const notFound = rejection.toLowerCase() === 'event not found'
    return { ok: false, error: rejection, status: notFound ? 404 : 409 }
  }

  const rawOutcome = typeof payload.outcome === 'string' ? payload.outcome.trim().toLowerCase().replace(/_/g, '-') : ''
  if (rawOutcome !== 'win' && rawOutcome !== 'try-again') {
    return { ok: false, error: UNCONFIRMED_SPIN_ERROR, status: 502 }
  }

  const amountNaira = rawOutcome === 'win' ? Number(payload.amount_naira ?? 0) : 0
  if (!Number.isFinite(amountNaira) || amountNaira < 0 || (rawOutcome === 'win' && amountNaira <= 0)) {
    return { ok: false, error: UNCONFIRMED_SPIN_ERROR, status: 502 }
  }

  return {
    ok: true,
    outcome: rawOutcome,
    amountNaira,
    winnerNumber: optionalInteger(payload.winner_number),
    notifyEmail: payload.notify_email === true,
  }
}

export type SpinPageEvent = {
  status: string
  starts_at: string | null
  ends_at: string | null
  spins_per_user: number
  eligibility: string
}

export type SpinPageState = { canSpin: boolean; reason: string }

function toNowMs(value: number | string | Date | undefined): number {
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value === 'string') {
    const parsed = Date.parse(value)
    if (!Number.isNaN(parsed)) return parsed
  }
  return Date.now()
}

export function resolveSpinPageState(
  event: SpinPageEvent,
  options: { qualified: boolean; spinsUsed: number; now?: number | string | Date },
): SpinPageState {
  const nowMs = toNowMs(options.now)
  if (!isSpinEventStarted(event.starts_at, nowMs)) {
    return { canSpin: false, reason: `Starts in ${countdown(event.starts_at, nowMs)}` }
  }
  if (event.status === 'cap_reached') return { canSpin: false, reason: 'Prize cap reached' }
  if (event.status === 'ended' || isSpinEventEnded(event.ends_at, nowMs)) {
    return { canSpin: false, reason: 'The event has ended' }
  }
  if (event.status !== 'live') return { canSpin: false, reason: 'Not active' }
  if (event.eligibility === 'qualified' && !options.qualified) {
    return { canSpin: false, reason: 'Not eligible: complete qualification' }
  }
  if (options.spinsUsed >= Number(event.spins_per_user ?? 0)) return { canSpin: false, reason: 'Already spun' }
  return { canSpin: true, reason: 'Ready to spin' }
}

export function historyOutcomeLabel(outcome: string | null | undefined, amountNaira: number | string | null | undefined): string {
  const normalized = typeof outcome === 'string' ? outcome.trim().toLowerCase().replace(/_/g, '-') : ''
  const amount = Number(amountNaira ?? 0)
  if (normalized === 'win' && Number.isFinite(amount) && amount > 0) {
    return `Won ₦${amount.toLocaleString('en-US')}`
  }
  return 'No win'
}

export type WheelSegment = { label: string; amountNaira?: number }

export type SpinWheelEventConfig = {
  fixed_prizes?: unknown
  random_min?: unknown
  random_max?: unknown
}

const WHEEL_SEGMENT_COUNT = 8
const FALLBACK_PRIZE_LABEL = 'Prize'
const TRY_AGAIN_LABEL = 'Try again'

function readWheelAmount(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value)
    return Number.isFinite(parsed) && parsed > 0 ? parsed : null
  }
  return null
}

function formatNaira(amount: number): string {
  return `₦${amount.toLocaleString('en-US', { maximumFractionDigits: 2 })}`
}

function fallbackWheelSegments(): WheelSegment[] {
  return Array.from({ length: WHEEL_SEGMENT_COUNT }, (_, index) => ({
    label: (TRY_AGAIN_SEGMENTS as readonly number[]).includes(index) ? TRY_AGAIN_LABEL : FALLBACK_PRIZE_LABEL,
  }))
}

// Labels only ever reflect prize values present on the event; unconfigured or malformed values
// fall back to the generic "Prize" label instead of inventing an amount.
export function buildWheelSegments(event: SpinWheelEventConfig | null | undefined): WheelSegment[] {
  const segments = fallbackWheelSegments()
  if (!event || typeof event !== 'object') return segments

  const fixedPrizes = Array.isArray(event.fixed_prizes) ? event.fixed_prizes : []
  PRIZE_SEGMENTS.forEach((segmentIndex, prizeIndex) => {
    if (prizeIndex < 3) {
      const amount = readWheelAmount(fixedPrizes[prizeIndex])
      if (amount !== null) segments[segmentIndex] = { label: formatNaira(amount), amountNaira: amount }
      return
    }
    const randomMin = readWheelAmount(event.random_min)
    const randomMax = readWheelAmount(event.random_max)
    if (randomMin !== null && randomMax !== null && randomMin <= randomMax) {
      segments[segmentIndex] = { label: `${formatNaira(randomMin)}–${formatNaira(randomMax)}` }
    }
  })

  return segments
}

export function segmentIndexForSpin(input: {
  outcome: SpinOutcome
  amountNaira: number
  fixedPrizes?: readonly unknown[] | null
  spinIndex?: number | null
  random?: () => number
}): number {
  if (input.outcome !== 'win') {
    const spinIndex = input.spinIndex ?? null
    const position = spinIndex !== null && Number.isInteger(spinIndex) && spinIndex >= 0
      ? spinIndex
      : Math.floor((input.random ?? Math.random)() * TRY_AGAIN_SEGMENTS.length)
    return TRY_AGAIN_SEGMENTS[position % TRY_AGAIN_SEGMENTS.length]
  }
  const prizes = Array.isArray(input.fixedPrizes) ? input.fixedPrizes.map((prize) => Number(prize)) : []
  const prizeIndex = prizes.findIndex((prize) => prize === input.amountNaira)
  if (prizeIndex >= 0 && prizeIndex < PRIZE_SEGMENTS.length) return PRIZE_SEGMENTS[prizeIndex]
  return PRIZE_SEGMENTS[PRIZE_SEGMENTS.length - 1]
}
