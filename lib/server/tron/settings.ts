import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import type { TronNetwork } from './config'

type Db = ReturnType<typeof createAdminClient>

export type TronPayoutMode = 'manual' | 'automatic'
export type TronRateMode = 'manual' | 'api'

export type TronPayoutSettings = {
  id: boolean
  mode: TronPayoutMode
  paused: boolean
  automation_enabled: boolean
  max_per_withdrawal_ngn: number | string | null
  per_user_daily_ngn: number | string | null
  global_daily_ngn: number | string | null
  batch_max_items: number
  fee_buffer_sun: number | string
  low_trx_alert_sun: number | string
  review_threshold_ngn: number | string | null
  deviation_pct: number | string
  rate_mode: TronRateMode
  manual_trx_usd_micro: number | string | null
  manual_ngn_per_usd_micro: number | string | null
  markup_pct: number | string
  rate_max_age_minutes: number
  explorer_base: string | null
  paused_reason: string | null
  paused_at: string | null
  paused_by: string | null
  updated_by: string | null
  updated_at: string
}

export const TRON_SETTINGS_DEFAULTS: Omit<TronPayoutSettings, 'updated_at'> = {
  id: true,
  mode: 'manual',
  paused: true,
  automation_enabled: false,
  max_per_withdrawal_ngn: null,
  per_user_daily_ngn: null,
  global_daily_ngn: null,
  batch_max_items: 5,
  fee_buffer_sun: 1_500_000,
  low_trx_alert_sun: 10_000_000,
  review_threshold_ngn: null,
  deviation_pct: 10,
  rate_mode: 'manual',
  manual_trx_usd_micro: null,
  manual_ngn_per_usd_micro: null,
  markup_pct: 0,
  rate_max_age_minutes: 15,
  explorer_base: null,
  paused_reason: null,
  paused_at: null,
  paused_by: null,
  updated_by: null,
}

export const DEFAULT_EXPLORER_BASE: Record<TronNetwork, string> = {
  mainnet: 'https://tronscan.org/#/transaction/',
  nile: 'https://nile.tronscan.org/#/transaction/',
}

export function explorerTxUrl(settings: Pick<TronPayoutSettings, 'explorer_base'> | null, network: TronNetwork, txid: string): string {
  const base = settings?.explorer_base?.trim() || DEFAULT_EXPLORER_BASE[network]
  return `${base}${encodeURIComponent(txid)}`
}

/** numeric() arrives from Postgres as a string; convert to a finite number or null. */
export function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

/** deviation_pct (e.g. 10 = 10%) → basis points used by the quote comparison. */
export function deviationThresholdBps(settings: Pick<TronPayoutSettings, 'deviation_pct'>): number {
  const pct = toNumberOrNull(settings.deviation_pct)
  if (pct === null || pct < 0) return 0
  return Math.round(pct * 100)
}

export async function loadTronSettings(supabase: Db): Promise<TronPayoutSettings | null> {
  const { data, error } = await supabase.from('tron_payout_settings').select('*').eq('id', true).maybeSingle()
  if (error || !data) return null
  return { ...TRON_SETTINGS_DEFAULTS, updated_at: new Date(0).toISOString(), ...data } as TronPayoutSettings
}
