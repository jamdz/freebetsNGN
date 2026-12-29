import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import { applyMarkup, toWholeBigInt } from '@/lib/tron/amount'

type Db = ReturnType<typeof createAdminClient>

export type TronRateSource = 'manual' | 'coingecko'
export type TronComputeAt = 'request' | 'send'

export type TronPayoutSettings = {
  id: boolean
  rate_source: TronRateSource
  manual_ngn_per_trx_micro: number | string | null
  manual_usd_per_trx_micro: number | string | null
  manual_rates_updated_at: string | null
  markup_bps: number
  max_rate_age_minutes: number
  compute_rate_at: TronComputeAt
  deviation_threshold_bps: number
  auto_batch_enabled: boolean
  auto_batch_max_items: number
  cached_ngn_per_trx_micro: number | string | null
  cached_usd_per_trx_micro: number | string | null
  cached_rate_at: string | null
  updated_at: string
  updated_by: string | null
}

export const TRON_SETTINGS_DEFAULTS: Omit<TronPayoutSettings, 'updated_at'> = {
  id: true,
  rate_source: 'manual',
  manual_ngn_per_trx_micro: null,
  manual_usd_per_trx_micro: null,
  manual_rates_updated_at: null,
  markup_bps: 0,
  max_rate_age_minutes: 15,
  compute_rate_at: 'send',
  deviation_threshold_bps: 1000,
  auto_batch_enabled: false,
  auto_batch_max_items: 5,
  cached_ngn_per_trx_micro: null,
  cached_usd_per_trx_micro: null,
  cached_rate_at: null,
  updated_by: null,
}

export async function loadTronSettings(supabase: Db): Promise<TronPayoutSettings | null> {
  const { data, error } = await supabase.from('tron_payout_settings').select('*').eq('id', true).maybeSingle()
  if (error || !data) return null
  return { ...TRON_SETTINGS_DEFAULTS, updated_at: new Date(0).toISOString(), ...data } as TronPayoutSettings
}

export type ResolvedTronRate = {
  /** Effective NGN-per-TRX rate after markup, micro-naira. This is what quotes use. */
  ngnPerTrxMicro: bigint
  usdPerTrxMicro: bigint | null
  baseNgnPerTrxMicro: bigint
  baseUsdPerTrxMicro: bigint | null
  source: TronRateSource
  at: string
}

type CoinGeckoResponse = { tron?: { usd?: unknown; ngn?: unknown } }

async function fetchCoinGeckoRates(): Promise<{ ngnMicro: bigint; usdMicro: bigint }> {
  const response = await fetch('https://api.coingecko.com/api/v3/simple/price?ids=tron&vs_currencies=usd,ngn', {
    headers: { accept: 'application/json' },
    signal: AbortSignal.timeout(6_000),
    cache: 'no-store',
  })
  if (!response.ok) throw new Error(`CoinGecko responded ${response.status}`)
  const payload = await response.json() as CoinGeckoResponse
  const usd = Number(payload?.tron?.usd)
  const ngn = Number(payload?.tron?.ngn)
  if (!Number.isFinite(usd) || !Number.isFinite(ngn) || usd <= 0 || ngn <= 0) throw new Error('CoinGecko returned an invalid TRON rate')
  const usdMicro = Math.round(usd * 1_000_000)
  const ngnMicro = Math.round(ngn * 1_000_000)
  if (!Number.isSafeInteger(usdMicro) || !Number.isSafeInteger(ngnMicro)) throw new Error('CoinGecko returned an out-of-range TRON rate')
  return { ngnMicro: BigInt(ngnMicro), usdMicro: BigInt(usdMicro) }
}

function cachedRateIsFresh(settings: TronPayoutSettings, now = Date.now()): boolean {
  if (!settings.cached_rate_at) return false
  const cachedAt = Date.parse(settings.cached_rate_at)
  if (!Number.isFinite(cachedAt)) return false
  return now - cachedAt <= settings.max_rate_age_minutes * 60_000
}

/**
 * Resolves the effective NGN-per-TRX rate (base + markup). CoinGecko rates are cached in
 * tron_payout_settings and reused until they are older than max_rate_age_minutes.
 * When fetching is not allowed (or fails) and the cache is stale, returns an error instead of
 * quoting on an old rate.
 */
export async function resolveTronRate(
  supabase: Db,
  settings: TronPayoutSettings,
  options: { allowFetch?: boolean } = {},
): Promise<{ rate: ResolvedTronRate } | { error: string }> {
  if (settings.rate_source === 'manual') {
    const baseNgn = toWholeBigInt(settings.manual_ngn_per_trx_micro)
    const baseUsd = toWholeBigInt(settings.manual_usd_per_trx_micro)
    if (!baseNgn || baseNgn <= 0n) return { error: 'Manual TRX rate is not set' }
    let ngnPerTrxMicro: bigint
    let usdPerTrxMicro: bigint | null
    try {
      ngnPerTrxMicro = applyMarkup(baseNgn, settings.markup_bps)
      usdPerTrxMicro = baseUsd && baseUsd > 0n ? applyMarkup(baseUsd, settings.markup_bps) : null
    } catch {
      return { error: 'TRX payout settings are invalid' }
    }
    return {
      rate: {
        ngnPerTrxMicro,
        usdPerTrxMicro,
        baseNgnPerTrxMicro: baseNgn,
        baseUsdPerTrxMicro: baseUsd && baseUsd > 0n ? baseUsd : null,
        source: 'manual',
        at: settings.manual_rates_updated_at ?? new Date().toISOString(),
      },
    }
  }

  let baseNgn = toWholeBigInt(settings.cached_ngn_per_trx_micro)
  let baseUsd = toWholeBigInt(settings.cached_usd_per_trx_micro)
  let fetchedAt = settings.cached_rate_at

  if (!cachedRateIsFresh(settings)) {
    if (!options.allowFetch) return { error: 'TRX rate is unavailable right now — try again shortly' }
    try {
      const fetched = await fetchCoinGeckoRates()
      baseNgn = fetched.ngnMicro
      baseUsd = fetched.usdMicro
      fetchedAt = new Date().toISOString()
      const { error: cacheError } = await supabase
        .from('tron_payout_settings')
        .update({ cached_ngn_per_trx_micro: Number(fetched.ngnMicro), cached_usd_per_trx_micro: Number(fetched.usdMicro), cached_rate_at: fetchedAt })
        .eq('id', true)
      if (cacheError) console.error('[tron-rates] rate cache update failed', { message: cacheError.message })
    } catch (error) {
      console.error('[tron-rates] CoinGecko fetch failed', { message: error instanceof Error ? error.message : 'unknown' })
      return { error: 'TRX rate is unavailable right now — try again shortly' }
    }
  }

  if (!baseNgn || baseNgn <= 0n) return { error: 'TRX rate is unavailable right now — try again shortly' }
  let ngnPerTrxMicro: bigint
  let usdPerTrxMicro: bigint | null
  try {
    ngnPerTrxMicro = applyMarkup(baseNgn, settings.markup_bps)
    usdPerTrxMicro = baseUsd && baseUsd > 0n ? applyMarkup(baseUsd, settings.markup_bps) : null
  } catch {
    return { error: 'TRX payout settings are invalid' }
  }
  return {
    rate: {
      ngnPerTrxMicro,
      usdPerTrxMicro,
      baseNgnPerTrxMicro: baseNgn,
      baseUsdPerTrxMicro: baseUsd && baseUsd > 0n ? baseUsd : null,
      source: 'coingecko',
      at: fetchedAt ?? new Date().toISOString(),
    },
  }
}
