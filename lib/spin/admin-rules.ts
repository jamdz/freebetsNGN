import { createHash } from 'node:crypto'
import { isSpinEventEnded } from './rules'

export const MISSING_NICKNAME_LABEL = 'Player'
const SPIN_DEVICE_SIGNAL_PREFIX = 'spin:v1'
export const FRAUD_RECENT_LIMIT = 20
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

export function approximateIp(value: unknown): string | null {
  if (typeof value !== 'string') return null
  let candidate = value.split(',')[0]?.trim() ?? ''
  if (!candidate) return null

  const bracketed = candidate.match(/^\[([^\]]+)\](?::\d+)?$/)
  if (bracketed) candidate = bracketed[1]
  else if (/^\d{1,3}(?:\.\d{1,3}){3}:\d+$/.test(candidate)) candidate = candidate.split(':')[0]

  const ipv4 = candidate.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (ipv4) {
    const octets = ipv4.slice(1, 5).map(Number)
    if (octets.some((octet) => octet > 255)) return null
    return `${octets[0]}.${octets[1]}.${octets[2]}.x`
  }

  const lower = candidate.toLowerCase()
  const mapped = lower.match(/^::ffff:(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/)
  if (mapped) {
    const octets = mapped.slice(1, 5).map(Number)
    if (octets.some((octet) => octet > 255)) return null
    return `${octets[0]}.${octets[1]}.${octets[2]}.x`
  }

  if (!lower.includes(':')) return null
  const [head] = lower.split('::')
  const groups = head ? head.split(':').filter(Boolean) : []
  if (!groups.length) return lower.startsWith('::') ? '::x' : null
  if (groups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))) return null
  return `${groups.slice(0, 3).join(':')}::x`
}

export function deviceHashFromSignals(input: { userAgent?: unknown; fingerprint?: unknown }): string | null {
  const userAgent = typeof input.userAgent === 'string' ? input.userAgent.trim() : ''
  const clientFingerprint = typeof input.fingerprint === 'string' ? input.fingerprint.trim() : ''
  if (!userAgent && !clientFingerprint) return null
  return createHash('sha256').update(`${clientFingerprint}|${userAgent}`).digest('hex').slice(0, 12)
}

export type SpinDeviceSignal = {
  spinId: string | null
  deviceHash: string | null
  approximateIp: string | null
}

// The existing public.devices table has no spin_result or IP columns and this change adds no
// migrations, so each spin appends a device row whose fingerprint embeds the spin id, device
// hash, and truncated IP. That keeps every spin linked to its signal using the existing schema.
export function buildSpinDeviceFingerprint(input: { spinId: string; deviceHash: string | null; approximateIp: string | null }): string {
  return [SPIN_DEVICE_SIGNAL_PREFIX, input.spinId, input.deviceHash ?? '-', input.approximateIp ?? '-'].join('|')
}

export function parseSpinDeviceFingerprint(value: unknown): SpinDeviceSignal {
  const empty: SpinDeviceSignal = { spinId: null, deviceHash: null, approximateIp: null }
  if (typeof value !== 'string') return empty
  const [prefix, spinId, deviceHash, approximateIp, ...rest] = value.split('|')
  if (prefix !== SPIN_DEVICE_SIGNAL_PREFIX || !spinId || rest.length) return empty
  const clean = (part: string | undefined) => (part && part !== '-' ? part : null)
  return { spinId, deviceHash: clean(deviceHash), approximateIp: clean(approximateIp) }
}

export type FraudRow = {
  id: string
  nickname: string
  outcome: string | null
  amount_naira: number
  ip: string | null
  device_hash: string | null
  created_at: string | null
}

export function buildFraudRows(
  spins: Array<{ id: string; outcome?: unknown; amount_naira?: unknown; created_at?: unknown; user?: unknown }>,
  devices: Array<{ fingerprint?: unknown }>,
): FraudRow[] {
  const signalsBySpin = new Map<string, SpinDeviceSignal>()
  for (const device of devices) {
    const signal = parseSpinDeviceFingerprint(device?.fingerprint)
    if (signal.spinId) signalsBySpin.set(signal.spinId, signal)
  }

  return spins.slice(0, FRAUD_RECENT_LIMIT).map((spin) => {
    const signal = signalsBySpin.get(spin.id)
    return {
      id: spin.id,
      nickname: nicknameFromEmbed(spin.user),
      outcome: typeof spin.outcome === 'string' ? spin.outcome : null,
      amount_naira: Number.isFinite(Number(spin.amount_naira)) ? Number(spin.amount_naira) : 0,
      ip: signal?.approximateIp ?? null,
      device_hash: signal?.deviceHash ?? null,
      created_at: typeof spin.created_at === 'string' ? spin.created_at : null,
    }
  })
}
