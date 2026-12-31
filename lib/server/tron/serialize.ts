import 'server-only'
import type { ResolvedTronRate } from './rate'
import { toNumberOrNull, type TronPayoutSettings } from './settings'

export type SerializedRate = {
  ngn_per_trx_micro: number
  usd_per_trx_micro: number
  base_ngn_per_trx_micro: number
  base_usd_per_trx_micro: number
  source: 'manual' | 'api'
  at: string
  age_minutes: number
  markup_pct: number
}

export function serializeRate(rate: ResolvedTronRate): SerializedRate {
  return {
    ngn_per_trx_micro: Number(rate.ngnPerTrxMicro),
    usd_per_trx_micro: Number(rate.usdPerTrxMicro),
    base_ngn_per_trx_micro: Number(rate.baseNgnPerTrxMicro),
    base_usd_per_trx_micro: Number(rate.baseUsdPerTrxMicro),
    source: rate.source,
    at: rate.at,
    age_minutes: rate.ageMinutes,
    markup_pct: rate.markupPct,
  }
}

export type SerializedSettings = {
  mode: 'manual' | 'automatic'
  paused: boolean
  automation_enabled: boolean
  max_per_withdrawal_ngn: number | null
  per_user_daily_ngn: number | null
  global_daily_ngn: number | null
  batch_max_items: number
  fee_buffer_sun: number
  low_trx_alert_sun: number
  review_threshold_ngn: number | null
  deviation_pct: number
  rate_mode: 'manual' | 'api'
  manual_trx_usd_micro: number | null
  manual_ngn_per_usd_micro: number | null
  markup_pct: number
  rate_max_age_minutes: number
  explorer_base: string | null
  paused_reason: string | null
  paused_at: string | null
  paused_by: string | null
  updated_by: string | null
  updated_at: string
}

export function serializeSettings(settings: TronPayoutSettings): SerializedSettings {
  return {
    mode: settings.mode,
    paused: Boolean(settings.paused),
    automation_enabled: Boolean(settings.automation_enabled),
    max_per_withdrawal_ngn: toNumberOrNull(settings.max_per_withdrawal_ngn),
    per_user_daily_ngn: toNumberOrNull(settings.per_user_daily_ngn),
    global_daily_ngn: toNumberOrNull(settings.global_daily_ngn),
    batch_max_items: Number(settings.batch_max_items),
    fee_buffer_sun: Number(settings.fee_buffer_sun),
    low_trx_alert_sun: Number(settings.low_trx_alert_sun),
    review_threshold_ngn: toNumberOrNull(settings.review_threshold_ngn),
    deviation_pct: toNumberOrNull(settings.deviation_pct) ?? 0,
    rate_mode: settings.rate_mode,
    manual_trx_usd_micro: toNumberOrNull(settings.manual_trx_usd_micro),
    manual_ngn_per_usd_micro: toNumberOrNull(settings.manual_ngn_per_usd_micro),
    markup_pct: toNumberOrNull(settings.markup_pct) ?? 0,
    rate_max_age_minutes: Number(settings.rate_max_age_minutes),
    explorer_base: settings.explorer_base ?? null,
    paused_reason: settings.paused_reason ?? null,
    paused_at: settings.paused_at ?? null,
    paused_by: settings.paused_by ?? null,
    updated_by: settings.updated_by ?? null,
    updated_at: settings.updated_at,
  }
}
