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

export type SpinAvailabilityEvent = {
  status: string
  starts_at: string | null
  ends_at: string | null
  spins_per_user: number
  eligibility: string
  cap_naira: number | null
  awarded_naira: number | null
}

export function evaluateSpinAvailability(input: {
  event: SpinAvailabilityEvent
  spinsUsed: number
  qualified: boolean
  ageVerified: boolean
  nowMs?: number
}): { canSpin: boolean; reason: string } {
  const nowMs = input.nowMs ?? Date.now()
  const { event } = input
  if (!isSpinEventStarted(event.starts_at, nowMs)) return { canSpin: false, reason: `Starts in ${countdown(event.starts_at, nowMs)}` }
  if (isSpinEventEnded(event.ends_at, nowMs) || event.status === 'ended') return { canSpin: false, reason: 'The event has ended' }
  if (event.status !== 'live') return { canSpin: false, reason: 'Not active' }
  if (!input.ageVerified) return { canSpin: false, reason: AGE_ELIGIBILITY_REASON }
  if (Number(event.awarded_naira ?? 0) >= Number(event.cap_naira ?? 0)) return { canSpin: false, reason: 'Prize cap reached' }
  if (event.eligibility === 'qualified' && !input.qualified) return { canSpin: false, reason: 'Not eligible: complete qualification' }
  if (input.spinsUsed >= Number(event.spins_per_user ?? 0)) return { canSpin: false, reason: 'Already spun' }
  return { canSpin: true, reason: 'Ready to spin' }
}

export type SpinOutcome = 'win' | 'try-again'

export type SpinRpcInterpretation =
  | { ok: true; outcome: SpinOutcome; amountNaira: number; recordedOutcome: string; spinIndex: number | null; winnerNumber: number | null }
  | { ok: false; kind: 'rejected'; message: string; status: number }
  | { ok: false; kind: 'error'; message: string }

type RpcPayload = Record<string, unknown>

const isRecord = (value: unknown): value is RpcPayload => typeof value === 'object' && value !== null && !Array.isArray(value)

const LOSING_OUTCOMES = new Set(['try-again', 'try_again', 'tryagain', 'loss', 'lose', 'lost', 'no_win', 'no-win', 'nowin', 'none'])

function extractPayload(raw: unknown): RpcPayload | null {
  if (Array.isArray(raw)) return raw.find(isRecord) ?? null
  return isRecord(raw) ? raw : null
}

function optionalInteger(value: unknown): number | null {
  if (value === null || value === undefined) return null
  const parsed = Number(value)
  return Number.isInteger(parsed) ? parsed : null
}

function rejectionStatus(message: string): number {
  if (/not found/i.test(message)) return 404
  if (/not eligible|eligib|age|account cannot spin|not allowed|suspended|banned|blocked/i.test(message)) return 403
  return 409
}

export function interpretSpinRpcResult(raw: unknown): SpinRpcInterpretation {
  const payload = extractPayload(raw)
  if (!payload) return { ok: false, kind: 'error', message: 'Spin returned no result' }

  const rejection = payload.error
  if (typeof rejection === 'string' && rejection.trim()) return { ok: false, kind: 'rejected', message: rejection.trim(), status: rejectionStatus(rejection) }
  if (rejection !== undefined && rejection !== null && rejection !== false) return { ok: false, kind: 'rejected', message: 'Spin was rejected', status: 409 }

  const recordedOutcome = typeof payload.outcome === 'string' ? payload.outcome.trim().toLowerCase() : ''
  if (!recordedOutcome) return { ok: false, kind: 'error', message: 'Spin result has no outcome' }

  const rawAmount = payload.amount_naira ?? payload.awarded_naira ?? 0
  const amount = typeof rawAmount === 'number' ? rawAmount : Number(rawAmount)
  if (!Number.isFinite(amount) || amount < 0) return { ok: false, kind: 'error', message: 'Spin result has an invalid amount' }

  const spinIndex = optionalInteger(payload.spin_index)
  const winnerNumber = optionalInteger(payload.winner_number)

  if (recordedOutcome === 'win') {
    if (amount <= 0) return { ok: false, kind: 'error', message: 'Winning spin recorded without a prize amount' }
    return { ok: true, outcome: 'win', amountNaira: amount, recordedOutcome, spinIndex, winnerNumber }
  }
  if (!LOSING_OUTCOMES.has(recordedOutcome)) return { ok: false, kind: 'error', message: `Unrecognised spin outcome: ${recordedOutcome}` }
  return { ok: true, outcome: 'try-again', amountNaira: 0, recordedOutcome, spinIndex, winnerNumber }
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
