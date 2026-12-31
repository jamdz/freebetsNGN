export type TronNetworkName = 'nile' | 'mainnet'

export type PublicTronWallet = {
  configured: boolean
  address: string | null
  fingerprint: string | null
  key_set: boolean
  key_version: number | null
  network: TronNetworkName | null
  updated_at: string | null
  updated_by: string | null
}

export type WalletResponse = {
  wallet: PublicTronWallet
  network: TronNetworkName | null
  network_config_error: boolean
  testnet: boolean
  mainnet_allowed: boolean
  production: boolean
  encryption_configured: boolean
  network_mismatch: boolean
}

export type RateInfo = {
  ngn_per_trx_micro: number
  usd_per_trx_micro: number
  base_ngn_per_trx_micro: number
  base_usd_per_trx_micro: number
  source: 'manual' | 'api'
  at: string
  age_minutes: number
  markup_pct: number
}

export type BalanceResponse = {
  wallet: PublicTronWallet
  network: TronNetworkName
  testnet: boolean
  wallet_configured: boolean
  balance_trx_sun: string | null
  balance_trx: string | null
  value_usd_micro: string | null
  value_ngn_micro: string | null
  rate: RateInfo | null
  rate_error: string | null
  low_balance: boolean
  low_trx_alert_sun: string | null
  refreshed_at: string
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

export type TronBatch = {
  id: string
  network: string
  trigger: string
  actor: string | null
  started_at: string
  finished_at: string | null
  items: number
  sent: number
  processing: number
  failed: number
  held_for_review: number
  total_trx_sun: string
  remaining_balance_sun: string | null
  breaker_tripped: boolean
  breaker_reason: string | null
  note: string | null
}

export type SettingsResponse = {
  migration_applied: boolean
  settings: SerializedSettings | null
  tron_enabled: boolean
  network: TronNetworkName | null
  testnet: boolean
  mainnet_allowed: boolean
  production: boolean
}

export type TronItem = {
  id: string
  withdrawal_id: string
  network: string
  address: string
  is_new_address: boolean
  status: string
  review_reason: string | null
  rate_override_approved: boolean
  estimate_trx_sun: string | null
  quote_ngn_per_trx_micro: number | null
  final_trx_sun: string | null
  final_ngn_per_trx_micro: number | null
  txid: string | null
  attempt_count: number
  last_error: string | null
  last_attempt_at: string | null
  sent_at: string | null
  created_at: string
  age_seconds: number
  is_new_account: boolean
  payable_here: boolean
  reference: string | null
  amount_naira: number | null
  fee_naira: number | null
  withdrawal_status: string | null
  reject_reason: string | null
  provider_reference: string | null
  user: { nickname?: string | null; email?: string | null; created_at?: string | null } | null
}

export type Overview = {
  migrationApplied: boolean
  networkConfigError: boolean
  network: TronNetworkName
  testnet: boolean
  mainnetAllowed: boolean
  production: boolean
  tronEnabled: boolean
  rules: { paused: boolean; minCashNaira: number; cashFeeNaira: number }
  settings: SerializedSettings | null
  explorerBase: string
  rate: RateInfo | null
  rateError: string | null
  wallet: PublicTronWallet
  blocked: Array<{ address: string; reason: string | null; created_at: string }>
  items: TronItem[]
  counts: Record<string, number>
  batches: TronBatch[]
}
