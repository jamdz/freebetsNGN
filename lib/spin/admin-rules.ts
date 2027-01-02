import { isSpinEventEnded } from './rules'

export const MISSING_NICKNAME_LABEL = 'Player'
const FIXED_PRIZE_SLOTS = 3

export function maskNickname(nickname: unknown): string {
  const value = typeof nickname === 'string' ? nickname.trim() : ''
  return value ? `${value.slice(0, 3)}***` : MISSING_NICKNAME_LABEL
}

export function nicknameFromEmbed(embed: unknown): string {
  const profile = Array.isArray(embed) ? embed[0] : embed
  return maskNickname(profile && typeof profile === 'object' ? (profile as { nickname?: unknown }).nickname : null)
}

export function safeFixedPrizes(value: unknown): number[] {
  if (!Array.isArray(value)) return []
  return value.map((prize) => Number(prize)).filter((prize) => Number.isFinite(prize) && prize >= 0)
}

export function computeWorstCasePayout(input: { fixedPrizes: unknown; winnersTarget: unknown; randomMax: unknown }): number {
  const prizes = safeFixedPrizes(input.fixedPrizes)
  const target = Number(input.winnersTarget)
  const randomMax = Number(input.randomMax)
  const extraWinners = Number.isFinite(target) && target > FIXED_PRIZE_SLOTS ? target - FIXED_PRIZE_SLOTS : 0
  const randomTotal = Number.isFinite(randomMax) && randomMax > 0 ? extraWinners * randomMax : 0
  return prizes.reduce((total, prize) => total + prize, 0) + randomTotal
}

export function spinLedgerReference(resultId: unknown): string {
  return `spin:${String(resultId ?? '')}`
}

// Winnings are credited by spin_user as `available` spin ledger rows, so pending rows only exist
// when a credit has not been settled yet; winning results without any ledger row are also outstanding.
export function computeOutstandingToSettle(results: unknown, ledger: unknown): number {
  const resultRows = Array.isArray(results) ? (results as { id?: unknown; outcome?: unknown; amount_naira?: unknown }[]) : []
  const ledgerRows = Array.isArray(ledger) ? (ledger as { status?: unknown; source_reference?: unknown; amount_naira?: unknown }[]) : []
  const referenced = new Set<string>()
  let pendingTotal = 0

  for (const row of ledgerRows) {
    const reference = typeof row?.source_reference === 'string' ? row.source_reference : ''
    if (!reference) continue
    referenced.add(reference)
    if (row.status !== 'pending') continue
    const amount = Number(row.amount_naira)
    if (Number.isFinite(amount) && amount > 0) pendingTotal += amount
  }

  let uncreditedTotal = 0
  for (const result of resultRows) {
    if (result?.outcome !== 'win' || result.id === null || result.id === undefined) continue
    if (referenced.has(spinLedgerReference(result.id))) continue
    const amount = Number(result.amount_naira)
    if (Number.isFinite(amount) && amount > 0) uncreditedTotal += amount
  }

  return Math.round((pendingTotal + uncreditedTotal) * 100) / 100
}

export type ActivationCheck =
  | { allowed: true }
  | { allowed: false; error: string }

export function evaluateEventActivation(input: {
  status: string | null
  ends_at: string | null
  cap_naira: number | null
  awarded_naira: number | null
  winners_target: number | null
  winners_count: number
  nowMs?: number
}): ActivationCheck {
  if (input.status === 'ended') return { allowed: false, error: 'Ended events cannot be reactivated' }
  if (input.status === 'cap_reached') return { allowed: false, error: 'Events that reached the prize cap cannot be reactivated' }
  if (isSpinEventEnded(input.ends_at, input.nowMs)) return { allowed: false, error: 'The event end date has already passed' }
  const cap = Number(input.cap_naira)
  if (Number.isFinite(cap) && cap > 0 && Number(input.awarded_naira ?? 0) >= cap) return { allowed: false, error: 'The prize cap has been reached' }
  const target = Number(input.winners_target)
  if (!Number.isFinite(target) || target <= 0) return { allowed: false, error: 'The winner target is not configured' }
  if (Number(input.winners_count) >= target) return { allowed: false, error: 'The winner target has been reached' }
  return { allowed: true }
}
