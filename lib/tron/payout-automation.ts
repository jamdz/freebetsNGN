// Pure rules for automatic TRX payout batches and the payout circuit breaker.
// No I/O here: every decision is a function of stored state and the clock.
// Shared by the server runner, the admin UI aging badge and the tests.

import { formatTrx } from './amount'
import { evaluateTronCaps, isNewTronAccount, type TronCapsInput } from './payout-rules'

/** Open payouts older than this show an "Aging" badge in the admin queue. */
export const AUTO_AGING_HOURS = 20

/** Automatic batches pause after this many consecutive failed sends. */
export const BREAKER_CONSECUTIVE_FAILURES = 3

/** More TRX withdrawal requests than this inside the window trips the breaker. */
export const REQUEST_SPIKE_WINDOW_MINUTES = 60
export const REQUEST_SPIKE_THRESHOLD = 20

/** A run lock older than this is treated as abandoned by a crashed worker and may be taken over. */
export const RUN_LOCK_STALE_MINUTES = 15

/** Send-time codes that mean the chain or node misbehaved; they trip the breaker immediately. */
export const UNEXPECTED_CHAIN_CODES = [
  'node_unavailable',
  'fees_unavailable',
  'build_failed',
  'broadcast_failed',
  'chain_failed',
  'wallet_missing',
  'wallet_key',
  'wallet_network',
  'wallet_key_version',
  'config',
  'db',
] as const

export function isUnexpectedChainCode(code: unknown): boolean {
  return typeof code === 'string' && (UNEXPECTED_CHAIN_CODES as readonly string[]).includes(code)
}

export function isAging(createdAt: unknown, nowMs: number = Date.now(), hours: number = AUTO_AGING_HOURS): boolean {
  if (typeof createdAt !== 'string') return false
  const created = Date.parse(createdAt)
  if (!Number.isFinite(created)) return false
  return nowMs - created >= hours * 60 * 60 * 1000
}

export type LaneSettings = { mode: string; automation_enabled: boolean; paused: boolean }
export type LaneDisabledReason = 'paused' | 'manual_mode' | 'automation_disabled'

/** New sends only run when mode=automatic AND automation is enabled AND the kill switch is off. */
export function automaticLaneEnabled(settings: LaneSettings): boolean {
  return automaticLaneDisabledReason(settings) === null
}

export function automaticLaneDisabledReason(settings: LaneSettings): LaneDisabledReason | null {
  if (settings.paused) return 'paused'
  if (settings.mode !== 'automatic') return 'manual_mode'
  if (settings.automation_enabled !== true) return 'automation_disabled'
  return null
}

export type AutoRuleReason = 'rate_stale' | 'threshold_unset' | 'above_threshold' | 'new_address' | 'new_account' | 'account_flagged' | 'caps'

/** Maps an auto-rule rejection to the review_reason stored on the payout item. */
export const AUTO_REVIEW_REASON: Record<AutoRuleReason, string> = {
  rate_stale: 'rate_unavailable',
  threshold_unset: 'auto_threshold_unset',
  above_threshold: 'above_review_threshold',
  new_address: 'new_address',
  new_account: 'new_account',
  account_flagged: 'account_flagged',
  caps: 'caps_exceeded',
}

export type AutoRuleInput = {
  amountNaira: bigint
  /** Automatic payouts never exceed this; null (or 0) means automatic sending cannot judge an amount. */
  reviewThresholdNgn: bigint | null
  isNewAddress: boolean
  accountStatus: string | null
  accountCreatedAt: string | null
  caps: TronCapsInput
  rateFresh: boolean
  nowMs?: number
}

export type AutoRuleVerdict =
  | { ok: true }
  | { ok: false; reason: AutoRuleReason; reviewReason: string; error: string }

/** Decides whether a requested payout may be sent without an admin looking at it. */
export function evaluateAutoRules(input: AutoRuleInput): AutoRuleVerdict {
  const reject = (reason: AutoRuleReason, error: string): AutoRuleVerdict => ({
    ok: false,
    reason,
    reviewReason: AUTO_REVIEW_REASON[reason],
    error,
  })

  if (!input.rateFresh) return reject('rate_stale', 'The TRX rate is not fresh, so this payout needs manual review.')
  if (input.reviewThresholdNgn === null || input.reviewThresholdNgn <= 0n) {
    return reject('threshold_unset', 'No automatic review threshold is configured, so this payout needs manual review.')
  }
  if (input.amountNaira > input.reviewThresholdNgn) {
    return reject('above_threshold', `\u20a6${input.amountNaira.toString()} is above the automatic payout threshold of \u20a6${input.reviewThresholdNgn.toString()}.`)
  }
  if (input.isNewAddress) return reject('new_address', 'This wallet address has not been paid before.')
  if (input.accountStatus !== 'active') return reject('account_flagged', 'The account is not active.')
  if (isNewTronAccount(input.accountCreatedAt, new Date(input.nowMs ?? Date.now()))) {
    return reject('new_account', 'The account is new.')
  }
  const caps = evaluateTronCaps(input.caps)
  if (!caps.ok) return reject('caps', caps.error)
  return { ok: true }
}

export type BreakerReason = 'low_balance' | 'stale_rate' | 'consecutive_failures' | 'request_spike' | 'chain_error'

export type BreakerInput = {
  consecutiveFailures: number
  balanceSun: bigint | null
  lowTrxAlertSun: bigint | null
  rateFresh: boolean
  requestsLastHour: number
  unexpectedChainCodes?: readonly string[]
}

export type BreakerVerdict = { tripped: false } | { tripped: true; reason: BreakerReason; message: string }

/** Decides whether the payout wallet must be paused before any more automatic sends happen. */
export function evaluateBreaker(input: BreakerInput): BreakerVerdict {
  const unexpected = input.unexpectedChainCodes ?? []
  if (unexpected.length > 0) {
    return {
      tripped: true,
      reason: 'chain_error',
      message: `Unexpected TRON network error (${unexpected[0]}). Automatic TRX payouts were paused.`,
    }
  }
  if (!input.rateFresh) {
    return { tripped: true, reason: 'stale_rate', message: 'The TRX rate is stale or unavailable. Automatic TRX payouts were paused.' }
  }
  if (input.balanceSun !== null && input.lowTrxAlertSun !== null && input.lowTrxAlertSun > 0n && input.balanceSun < input.lowTrxAlertSun) {
    return {
      tripped: true,
      reason: 'low_balance',
      message: `Payout wallet balance is ${formatTrx(input.balanceSun)} TRX, below the low balance alert of ${formatTrx(input.lowTrxAlertSun)} TRX. Automatic TRX payouts were paused.`,
    }
  }
  if (input.consecutiveFailures >= BREAKER_CONSECUTIVE_FAILURES) {
    return {
      tripped: true,
      reason: 'consecutive_failures',
      message: `${input.consecutiveFailures} consecutive TRX payout failures. Automatic TRX payouts were paused.`,
    }
  }
  if (input.requestsLastHour >= REQUEST_SPIKE_THRESHOLD) {
    return {
      tripped: true,
      reason: 'request_spike',
      message: `${input.requestsLastHour} TRX withdrawal requests in the last ${REQUEST_SPIKE_WINDOW_MINUTES} minutes (limit ${REQUEST_SPIKE_THRESHOLD}). Automatic TRX payouts were paused.`,
    }
  }
  return { tripped: false }
}

/**
 * Counts failed sends at the tail of the batch log (newest first). A batch that sent at least
 * one payout ends the streak; runs that attempted nothing neither extend nor reset it.
 */
export function consecutiveFailuresFromBatches(rows: ReadonlyArray<{ sent?: unknown; failed?: unknown }>): number {
  let total = 0
  for (const row of rows) {
    const sent = Math.max(0, Number(row.sent ?? 0) || 0)
    const failed = Math.max(0, Number(row.failed ?? 0) || 0)
    if (sent > 0) break
    total += failed
  }
  return total
}
