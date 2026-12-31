// Pure send-time rules shared by the TRX payout engine and its tests.
// No I/O here: every decision is a function of stored state and the clock.

/** Automatic (batch/cron) sends stop retrying a payout after this many attempts. Manual sends are unlimited. */
export const MAX_AUTO_SEND_ATTEMPTS = 3

/** Minutes-style grace added to a signed transaction's expiration before it may be treated as expired. */
export const TX_EXPIRY_GRACE_MS = 60_000

export type PayoutReceiptInfo = {
  id?: unknown
  blockNumber?: unknown
  blockTimeStamp?: unknown
  fee?: unknown
  receipt?: { result?: unknown } | null
} | null | undefined

/** TRON raw_data.expiration is milliseconds since the Unix epoch. */
export function signedTxExpirationMs(signedTx: unknown): number | null {
  if (!signedTx || typeof signedTx !== 'object') return null
  const raw = (signedTx as { raw_data?: unknown }).raw_data
  if (!raw || typeof raw !== 'object') return null
  const expiration = (raw as { expiration?: unknown }).expiration
  const value = typeof expiration === 'string' && /^\d{1,16}$/.test(expiration.trim())
    ? Number(expiration)
    : typeof expiration === 'number' ? expiration : NaN
  return Number.isFinite(value) && value > 0 ? value : null
}

/** Unknown expiration can never prove a transaction is dead, so it is treated as not expired. */
export function isSignedTxExpired(signedTx: unknown, nowMs: number, graceMs: number = TX_EXPIRY_GRACE_MS): boolean {
  const expiration = signedTxExpirationMs(signedTx)
  if (expiration === null) return false
  return nowMs > expiration + graceMs
}

/** A replacement transaction is only allowed when the old one is expired AND confirmed absent from chain. */
export function mayReplaceTransaction(input: { signedTx: unknown; nowMs: number; confirmedAbsent: boolean; graceMs?: number }): boolean {
  if (!input.confirmedAbsent) return false
  return isSignedTxExpired(input.signedTx, input.nowMs, input.graceMs)
}

/** A mined transaction counts as success only when the receipt does not report a non-SUCCESS result. */
export function isConfirmedSuccess(info: PayoutReceiptInfo): boolean {
  if (!info || typeof info !== 'object') return false
  // Native TRX transfers can come back without a receipt result; only a non-zero block makes it mined.
  if (typeof info.blockNumber !== 'number' || !(info.blockNumber > 0)) return false
  const result = info.receipt?.result
  return typeof result !== 'string' || result === 'SUCCESS'
}

export function isConfirmedFailure(info: PayoutReceiptInfo): boolean {
  if (!info || typeof info !== 'object') return false
  const result = info.receipt?.result
  return typeof result === 'string' && result !== 'SUCCESS'
}

export function balanceCoversPayout(input: { balanceSun: bigint; amountSun: bigint; chainFeeSun: bigint; bufferSun: bigint }): boolean {
  return input.balanceSun >= input.amountSun + input.chainFeeSun + input.bufferSun
}

/** Automatic retries are capped; a manual admin send ignores the cap. */
export function retryCapReached(attemptCount: unknown, manual: boolean): boolean {
  if (manual) return false
  const count = typeof attemptCount === 'number' ? attemptCount : Number(attemptCount ?? 0)
  if (!Number.isFinite(count)) return true
  return count >= MAX_AUTO_SEND_ATTEMPTS
}
