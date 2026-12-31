import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import { applyMarkup, MICRO_PER_UNIT, toWholeBigInt } from '@/lib/tron/amount'
import { loadTronSettings, toNumberOrNull, type TronPayoutSettings, type TronRateMode } from './settings'

type Db = ReturnType<typeof createAdminClient>

export type TronRateSource = TronRateMode

export type ResolvedTronRate = {
  /** Effective NGN-per-TRX rate after markup, micro-naira. This is what quotes use. */
  ngnPerTrxMicro: bigint
  /** Effective USD-per-TRX after markup, micro-USD. */
  usdPerTrxMicro: bigint
  baseNgnPerTrxMicro: bigint
  baseUsdPerTrxMicro: bigint
  source: TronRateSource
  at: string
  ageMinutes: number
  markupPct: number
}

export type FxQuote = { trxUsdMicro: bigint; ngnPerUsdMicro: bigint }

/** markup_pct (0–50, two decimals) → basis points used by the integer markup helper. */
export function markupBpsFromPct(markupPct: unknown): number | null {
  const pct = toNumberOrNull(markupPct)
  if (pct === null || pct < 0 || pct > 50) return null
  const bps = Math.round(pct * 100)
  return bps >= 0 && bps <= 5000 ? bps : null
}

/**
 * NGN per TRX in micro-naira from NGN per USD and USD per TRX (both micro).
 * NGN/TRX = (NGN/USD) × (USD/TRX). Floors.
 */
export function deriveNgnPerTrxMicro(ngnPerUsdMicro: bigint, trxUsdMicro: bigint): bigint {
  if (ngnPerUsdMicro <= 0n || trxUsdMicro <= 0n) throw new Error('Invalid FX quote')
  return (ngnPerUsdMicro * trxUsdMicro) / MICRO_PER_UNIT
}

export function rateAgeMinutes(at: string, now = Date.now()): number {
  const parsed = Date.parse(at)
  if (!Number.isFinite(parsed)) return Number.POSITIVE_INFINITY
  return Math.max(0, Math.floor((now - parsed) / 60_000))
}

export function isRateFresh(at: string, maxAgeMinutes: number, now = Date.now()): boolean {
  const parsed = Date.parse(at)
  if (!Number.isFinite(parsed)) return false
  if (maxAgeMinutes <= 0) return false
  return now - parsed <= maxAgeMinutes * 60_000
}

function buildResolved(source: TronRateSource, quote: FxQuote, at: string, markupBps: number, markupPct: number, now: number): ResolvedTronRate {
  const baseNgnPerTrxMicro = deriveNgnPerTrxMicro(quote.ngnPerUsdMicro, quote.trxUsdMicro)
  return {
    ngnPerTrxMicro: applyMarkup(baseNgnPerTrxMicro, markupBps),
    usdPerTrxMicro: applyMarkup(quote.trxUsdMicro, markupBps),
    baseNgnPerTrxMicro,
    baseUsdPerTrxMicro: quote.trxUsdMicro,
    source,
    at,
    ageMinutes: rateAgeMinutes(at, now),
    markupPct,
  }
}

type CoinGeckoResponse = { tron?: { usd?: unknown; ngn?: unknown } }
const COINGECKO_URL = 'https://api.coingecko.com/api/v3/simple/price?ids=tron&vs_currencies=usd,ngn'

async function fetchCoinGeckoQuote(now: number): Promise<FxQuote> {
  const response = await fetch(COINGECKO_URL, {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(6_000),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`CoinGecko responded ${response.status}`)
  const payload = await response.json() as CoinGeckoResponse
  const usd = Number(payload?.tron?.usd)
  const ngn = Number(payload?.tron?.ngn)
  if (!Number.isFinite(usd) || !Number.isFinite(ngn) || usd <= 0 || ngn <= 0) throw new Error('CoinGecko returned an invalid TRON rate')
  const trxUsdMicro = Math.round(usd * Number(MICRO_PER_UNIT))
  const ngnPerUsdMicro = Math.round((ngn / usd) * Number(MICRO_PER_UNIT))
  if (!Number.isSafeInteger(trxUsdMicro) || !Number.isSafeInteger(ngnPerUsdMicro) || trxUsdMicro <= 0 || ngnPerUsdMicro <= 0) {
    throw new Error('CoinGecko returned an out-of-range TRON rate')
  }
  void now
  return { trxUsdMicro: BigInt(trxUsdMicro), ngnPerUsdMicro: BigInt(ngnPerUsdMicro) }
}

type RateLogRow = { trx_usd_micro: number | string; ngn_per_usd_micro: number | string; fetched_at: string }

async function latestApiLog(supabase: Db): Promise<RateLogRow | null> {
  const { data, error } = await supabase
    .from('fx_rate_log')
    .select('trx_usd_micro,ngn_per_usd_micro,fetched_at')
    .eq('source', 'api')
    .order('fetched_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error || !data) return null
  return data as RateLogRow
}

function rowToQuote(row: RateLogRow): FxQuote | null {
  const trxUsdMicro = toWholeBigInt(row.trx_usd_micro)
  const ngnPerUsdMicro = toWholeBigInt(row.ngn_per_usd_micro)
  if (!trxUsdMicro || trxUsdMicro <= 0n || !ngnPerUsdMicro || ngnPerUsdMicro <= 0n) return null
  return { trxUsdMicro, ngnPerUsdMicro }
}

function manualQuote(settings: TronPayoutSettings): FxQuote | null {
  const trxUsdMicro = toWholeBigInt(settings.manual_trx_usd_micro)
  const ngnPerUsdMicro = toWholeBigInt(settings.manual_ngn_per_usd_micro)
  if (!trxUsdMicro || trxUsdMicro <= 0n || !ngnPerUsdMicro || ngnPerUsdMicro <= 0n) return null
  return { trxUsdMicro, ngnPerUsdMicro }
}

/**
 * Resolves the effective NGN-per-TRX rate (base FX × markup).
 * Manual rates come from settings. API rates come from the newest fx_rate_log row and are
 * refused once they are older than rate_max_age_minutes — a stale rate is never quoted.
 */
export async function resolveTronRate(
  supabase: Db,
  settings: TronPayoutSettings,
  options: { allowFetch?: boolean; now?: number } = {},
): Promise<{ rate: ResolvedTronRate } | { error: string }> {
  const now = options.now ?? Date.now()
  const markupBps = markupBpsFromPct(settings.markup_pct)
  if (markupBps === null) return { error: 'TRX payout settings are invalid' }
  const markupPct = markupBps / 100
  const maxAge = settings.rate_max_age_minutes

  if (settings.rate_mode === 'manual') {
    const quote = manualQuote(settings)
    if (!quote) return { error: 'Manual TRX rate is not set' }
    return { rate: buildResolved('manual', quote, settings.updated_at ?? new Date(now).toISOString(), markupBps, markupPct, now) }
  }

  const latest = await latestApiLog(supabase)
  const latestQuote = latest ? rowToQuote(latest) : null
  if (latest && latestQuote && isRateFresh(latest.fetched_at, maxAge, now)) {
    return { rate: buildResolved('api', latestQuote, latest.fetched_at, markupBps, markupPct, now) }
  }

  if (!options.allowFetch) {
    return {
      error: latest && latestQuote
        ? `TRX rate is stale (older than ${maxAge} minutes). Refresh the rate and try again.`
        : 'TRX rate is unavailable right now — try again shortly',
    }
  }

  try {
    const quote = await fetchCoinGeckoQuote(now)
    const fetchedAt = new Date(now).toISOString()
    const { error: logError } = await supabase.from('fx_rate_log').insert({
      source: 'api',
      trx_usd_micro: Number(quote.trxUsdMicro),
      ngn_per_usd_micro: Number(quote.ngnPerUsdMicro),
      fetched_at: fetchedAt,
    })
    if (logError) console.error('[tron-rate] fx_rate_log insert failed', { message: logError.message })
    return { rate: buildResolved('api', quote, fetchedAt, markupBps, markupPct, now) }
  } catch (error) {
    console.error('[tron-rate] CoinGecko fetch failed', { message: error instanceof Error ? error.message : 'unknown' })
    return {
      error: latest && latestQuote
        ? 'TRX rate is stale and the live rate could not be refreshed right now — try again shortly'
        : 'TRX rate is unavailable right now — try again shortly',
    }
  }
}

/** Fetches a fresh API rate, appends it to fx_rate_log and returns the resolved rate. */
export async function refreshTronRate(
  supabase: Db,
  settings: TronPayoutSettings,
  options: { now?: number } = {},
): Promise<{ rate: ResolvedTronRate } | { error: string }> {
  if (settings.rate_mode !== 'api') return { error: 'Rate mode is manual. Switch the rate source to API before refreshing.' }
  const now = options.now ?? Date.now()
  const markupBps = markupBpsFromPct(settings.markup_pct)
  if (markupBps === null) return { error: 'TRX payout settings are invalid' }
  try {
    const quote = await fetchCoinGeckoQuote(now)
    const fetchedAt = new Date(now).toISOString()
    const { error: logError } = await supabase.from('fx_rate_log').insert({
      source: 'api',
      trx_usd_micro: Number(quote.trxUsdMicro),
      ngn_per_usd_micro: Number(quote.ngnPerUsdMicro),
      fetched_at: fetchedAt,
    })
    if (logError) return { error: 'Unable to record the refreshed rate. Is the wallet vault migration applied?' }
    return { rate: buildResolved('api', quote, fetchedAt, markupBps, markupBps / 100, now) }
  } catch (error) {
    console.error('[tron-rate] refresh failed', { message: error instanceof Error ? error.message : 'unknown' })
    return { error: 'Could not fetch a live TRX rate right now — try again shortly' }
  }
}

export { loadTronSettings }
