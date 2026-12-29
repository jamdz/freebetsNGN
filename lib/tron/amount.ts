// Pure TRX amount math shared by server code and UI. TRX is always handled in
// sun (1 TRX = 1,000,000 sun) with bigint; NGN-per-TRX rates are stored as
// micro-naira (1 NGN = 1,000,000 micro). Nothing here uses floating point.

export const SUN_PER_TRX = 1_000_000n
export const MICRO_PER_UNIT = 1_000_000n
// Keeps sun amounts representable as exact JS numbers for JSON/RPC payloads (9 billion TRX).
export const MAX_PAYOUT_SUN = 9_000_000_000_000_000n

/** Reads a whole-naira amount coming from Postgres numeric/JSON without going through float math. */
export function toWholeBigInt(value: unknown): bigint | null {
  if (typeof value === 'bigint') return value
  if (typeof value === 'number') return Number.isSafeInteger(value) ? BigInt(value) : null
  if (typeof value === 'string' && /^\d+(?:\.0+)?$/.test(value.trim())) return BigInt(value.trim().split('.')[0])
  return null
}

/** Parses a non-negative decimal string/number (up to 6 decimals) into micro-units. */
export function parseDecimalToMicro(value: unknown): bigint | null {
  const raw = typeof value === 'number' ? (Number.isFinite(value) ? value.toFixed(6) : '') : typeof value === 'string' ? value.trim() : ''
  if (!/^\d{1,12}(?:\.\d{1,6})?$/.test(raw)) return null
  const [whole, fraction = ''] = raw.split('.')
  return BigInt(whole) * MICRO_PER_UNIT + BigInt(fraction.padEnd(6, '0'))
}

export function formatMicro(micro: bigint | string | number): string {
  const value = typeof micro === 'bigint' ? micro : BigInt(micro)
  return formatUnits(value, 6)
}

export function formatTrx(sun: bigint | string | number): string {
  const value = typeof sun === 'bigint' ? sun : BigInt(sun)
  return formatUnits(value, 6)
}

function formatUnits(value: bigint, decimals: number): string {
  const negative = value < 0n
  const absolute = negative ? -value : value
  const divisor = 10n ** BigInt(decimals)
  const whole = absolute / divisor
  const fraction = (absolute % divisor).toString().padStart(decimals, '0').replace(/0+$/, '')
  const body = fraction ? `${whole}.${fraction}` : whole.toString()
  return negative ? `-${body}` : body
}

/** Applies the admin markup (basis points) to the base NGN-per-TRX micro rate. Floors. */
export function applyMarkup(baseMicro: bigint, markupBps: number): bigint {
  if (!Number.isInteger(markupBps) || markupBps < 0 || markupBps > 5000) throw new Error('Invalid markup')
  return (baseMicro * BigInt(10_000 + markupBps)) / 10_000n
}

/**
 * Converts a whole-naira payout to sun, rounding down so the platform never overpays.
 * ngnPerTrxMicro is micro-naira per 1 TRX.
 */
export function quoteSunForNaira(amountNaira: bigint, ngnPerTrxMicro: bigint): bigint {
  if (amountNaira <= 0n) throw new Error('Invalid amount')
  if (ngnPerTrxMicro <= 0n) throw new Error('Invalid rate')
  return (amountNaira * SUN_PER_TRX * MICRO_PER_UNIT) / ngnPerTrxMicro
}

/** Absolute deviation between estimate and final, in basis points (floored). */
export function deviationBps(estimateSun: bigint, finalSun: bigint): number {
  if (estimateSun <= 0n) return 1_000_000
  const delta = finalSun >= estimateSun ? finalSun - estimateSun : estimateSun - finalSun
  return Number((delta * 10_000n) / estimateSun)
}

export function shortenTronAddress(address: string): string {
  if (address.length <= 14) return address
  return `${address.slice(0, 6)}…${address.slice(-6)}`
}
