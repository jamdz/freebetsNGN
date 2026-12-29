import { NextResponse } from 'next/server'
import { requireAdminApi } from '@/lib/admin-api'
import { canUseTronNetwork, getTronNetwork, type TronNetwork } from '@/lib/server/tron/config'
import { loadTronSettings, resolveTronRate } from '@/lib/server/tron/rates'

function toNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

// Sun amounts travel as strings in JSON so no precision is ever lost.
function toSunStringOrNull(value: unknown): string | null {
  if (value === null || value === undefined || value === '') return null
  return String(value)
}

export async function GET() {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const db = auth.supabase

  let network: TronNetwork = 'nile'
  let networkConfigError = false
  let mainnetAllowed = false
  try {
    network = getTronNetwork()
    mainnetAllowed = canUseTronNetwork(network)
  } catch {
    networkConfigError = true
  }

  const [settings, rulesResult, walletResult, blockedResult, itemsResult] = await Promise.all([
    loadTronSettings(db),
    db.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle(),
    db.from('tron_payout_wallet').select('network,address,updated_at,updated_by').eq('id', true).maybeSingle(),
    db.from('tron_blocked_addresses').select('address,reason,created_at').order('created_at', { ascending: false }).limit(100),
    db.from('tron_payout_items').select('*').order('created_at', { ascending: false }).limit(60),
  ])

  const rules = (rulesResult.data?.withdrawal_rules ?? {}) as Record<string, unknown>
  const migrationApplied = Boolean(settings)

  let rate: { ngn_per_trx_micro: number; usd_per_trx_micro: number | null; base_ngn_per_trx_micro: number; source: string; at: string } | null = null
  let rateError: string | null = null
  if (settings) {
    const resolved = await resolveTronRate(db, settings, { allowFetch: true })
    if ('error' in resolved) rateError = resolved.error
    else rate = {
      ngn_per_trx_micro: Number(resolved.rate.ngnPerTrxMicro),
      usd_per_trx_micro: resolved.rate.usdPerTrxMicro === null ? null : Number(resolved.rate.usdPerTrxMicro),
      base_ngn_per_trx_micro: Number(resolved.rate.baseNgnPerTrxMicro),
      source: resolved.rate.source,
      at: resolved.rate.at,
    }
  }

  const rawItems = (itemsResult.data ?? []) as Array<Record<string, unknown>>
  const withdrawalIds = rawItems.map((item) => item.withdrawal_id as string)
  const withdrawalsById = new Map<string, Record<string, unknown>>()
  if (withdrawalIds.length) {
    const { data: withdrawals } = await db
      .from('withdrawals')
      .select('id,user_id,method,amount_naira,fee_naira,status,reference,created_at,reject_reason,provider_reference,user:profiles!withdrawals_user_id_fkey(nickname,email)')
      .in('id', withdrawalIds)
    for (const row of withdrawals ?? []) withdrawalsById.set(row.id as string, row as Record<string, unknown>)
  }

  const counts: Record<string, number> = { awaiting_approval: 0, manual_review: 0, approved: 0, sending: 0, sent: 0, failed: 0, cancelled: 0 }
  const items = rawItems.map((item) => {
    const withdrawal = withdrawalsById.get(item.withdrawal_id as string)
    const status = String(item.status ?? 'awaiting_approval')
    counts[status] = (counts[status] ?? 0) + 1
    return {
      id: item.id,
      withdrawal_id: item.withdrawal_id,
      network: item.network,
      address: item.address,
      is_new_address: Boolean(item.is_new_address),
      status,
      review_reason: item.review_reason ?? null,
      rate_override_approved: Boolean(item.rate_override_approved),
      estimate_trx_sun: toSunStringOrNull(item.estimate_trx_sun),
      quote_ngn_per_trx_micro: toNumberOrNull(item.quote_ngn_per_trx_micro),
      final_trx_sun: toSunStringOrNull(item.final_trx_sun),
      final_ngn_per_trx_micro: toNumberOrNull(item.final_ngn_per_trx_micro),
      txid: item.txid ?? null,
      attempt_count: Number(item.attempt_count ?? 0),
      last_error: item.last_error ?? null,
      last_attempt_at: item.last_attempt_at ?? null,
      sent_at: item.sent_at ?? null,
      created_at: item.created_at,
      payable_here: item.network === network && mainnetAllowed,
      reference: withdrawal?.reference ?? null,
      amount_naira: toNumberOrNull(withdrawal?.amount_naira),
      fee_naira: toNumberOrNull(withdrawal?.fee_naira),
      withdrawal_status: withdrawal?.status ?? null,
      reject_reason: withdrawal?.reject_reason ?? null,
      provider_reference: withdrawal?.provider_reference ?? null,
      user: withdrawal?.user ?? null,
    }
  })

  const wallet = walletResult.data
    ? { configured: true, address: walletResult.data.address as string, network: walletResult.data.network as string, updated_at: walletResult.data.updated_at as string, updated_by: walletResult.data.updated_by as string | null }
    : { configured: false, address: null, network: null, updated_at: null, updated_by: null }

  return NextResponse.json({
    migrationApplied,
    networkConfigError,
    network,
    testnet: network === 'nile',
    mainnetAllowed,
    tronEnabled: rules.tronEnabled === true,
    rules: {
      paused: rules.paused === true,
      minCashNaira: toNumberOrNull(rules.minCashNaira) ?? 0,
      cashFeeNaira: toNumberOrNull(rules.cashFeeNaira) ?? 0,
    },
    settings: settings ? {
      rate_source: settings.rate_source,
      manual_ngn_per_trx_micro: toNumberOrNull(settings.manual_ngn_per_trx_micro),
      manual_usd_per_trx_micro: toNumberOrNull(settings.manual_usd_per_trx_micro),
      manual_rates_updated_at: settings.manual_rates_updated_at,
      markup_bps: settings.markup_bps,
      max_rate_age_minutes: settings.max_rate_age_minutes,
      compute_rate_at: settings.compute_rate_at,
      deviation_threshold_bps: settings.deviation_threshold_bps,
      auto_batch_enabled: settings.auto_batch_enabled,
      auto_batch_max_items: settings.auto_batch_max_items,
      cached_rate_at: settings.cached_rate_at,
      updated_at: settings.updated_at,
      updated_by: settings.updated_by,
    } : null,
    rate,
    rateError,
    wallet,
    blocked: (blockedResult.data ?? []).map((row) => ({ address: row.address as string, reason: (row.reason as string | null) ?? null, created_at: row.created_at as string })),
    items,
    counts,
  })
}
