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
