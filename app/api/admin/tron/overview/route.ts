import { NextResponse } from 'next/server'
import { requireTronAdminRead } from '@/lib/admin-tron'
import { canUseTronNetwork, getTronNetwork, isTronProduction, type TronNetwork } from '@/lib/server/tron/config'
import { DEFAULT_EXPLORER_BASE, loadTronSettings } from '@/lib/server/tron/settings'
import { resolveTronRate } from '@/lib/server/tron/rate'
import { getPublicWallet } from '@/lib/server/tron/wallet'
import { serializeRate, serializeSettings } from '@/lib/server/tron/serialize'
import { isNewTronAccount } from '@/lib/tron/payout-rules'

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
  const auth = await requireTronAdminRead()
  if ('response' in auth) return auth.response
  const db = auth.db

  let network: TronNetwork = 'nile'
  let networkConfigError = false
  let mainnetAllowed = false
  try {
    network = getTronNetwork()
    mainnetAllowed = canUseTronNetwork(network)
  } catch {
    networkConfigError = true
  }

  const [settings, rulesResult, walletResult, blockedResult, itemsResult, batchesResult] = await Promise.all([
    loadTronSettings(db),
    db.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle(),
    getPublicWallet(db).catch(() => null),
    db.from('tron_blocked_addresses').select('address,reason,created_at').order('created_at', { ascending: false }).limit(100),
    db.from('tron_payout_items').select('*').order('created_at', { ascending: false }).limit(250),
    db.from('tron_payout_batches').select('id,network,trigger,actor,started_at,finished_at,items,sent,processing,failed,held_for_review,total_trx_sun,remaining_balance_sun,breaker_tripped,breaker_reason,note').order('started_at', { ascending: false }).limit(20),
  ])

  const rules = (rulesResult.data?.withdrawal_rules ?? {}) as Record<string, unknown>
  const migrationApplied = Boolean(settings)

  let rate: ReturnType<typeof serializeRate> | null = null
  let rateError: string | null = null
  if (settings) {
    // Overview never fetches a rate; the admin refreshes it explicitly.
    const resolved = await resolveTronRate(db, settings, { allowFetch: false })
    if ('error' in resolved) rateError = resolved.error
    else rate = serializeRate(resolved.rate)
  }

  const rawItems = (itemsResult.data ?? []) as Array<Record<string, unknown>>
  const withdrawalIds = rawItems.map((item) => item.withdrawal_id as string)
  const withdrawalsById = new Map<string, Record<string, unknown>>()
  if (withdrawalIds.length) {
    const { data: withdrawals } = await db
      .from('withdrawals')
      .select('id,user_id,method,amount_naira,fee_naira,status,reference,created_at,reject_reason,provider_reference,user:profiles!withdrawals_user_id_fkey(nickname,email,created_at)')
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
      age_seconds: Math.max(0, Math.floor((Date.now() - Date.parse(String(item.created_at ?? ''))) / 1000)) || 0,
      is_new_account: isNewTronAccount((withdrawal?.user as { created_at?: string | null } | null | undefined)?.created_at),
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

  const wallet = walletResult ?? {
    configured: false, address: null, fingerprint: null, key_set: false, key_version: null, network: null, updated_at: null, updated_by: null,
  }

  return NextResponse.json({
    migrationApplied,
    networkConfigError,
    network,
    testnet: network === 'nile',
    mainnetAllowed,
    production: isTronProduction(),
    tronEnabled: rules.tronEnabled === true,
    rules: {
      paused: rules.paused === true,
      minCashNaira: toNumberOrNull(rules.minCashNaira) ?? 0,
      cashFeeNaira: toNumberOrNull(rules.cashFeeNaira) ?? 0,
    },
    settings: settings ? serializeSettings(settings) : null,
    explorerBase: settings?.explorer_base?.trim() || DEFAULT_EXPLORER_BASE[network],
    rate,
    rateError,
    wallet,
    blocked: (blockedResult.data ?? []).map((row) => ({ address: row.address as string, reason: (row.reason as string | null) ?? null, created_at: row.created_at as string })),
    items,
    counts,
    batches: ((batchesResult.error ? [] : batchesResult.data) ?? []).map((row) => ({
      id: row.id as string,
      network: row.network as string,
      trigger: row.trigger as string,
      actor: (row.actor as string | null) ?? null,
      started_at: row.started_at as string,
      finished_at: (row.finished_at as string | null) ?? null,
      items: Number(row.items ?? 0),
      sent: Number(row.sent ?? 0),
      processing: Number(row.processing ?? 0),
      failed: Number(row.failed ?? 0),
      held_for_review: Number(row.held_for_review ?? 0),
      total_trx_sun: String(row.total_trx_sun ?? '0'),
      remaining_balance_sun: row.remaining_balance_sun === null || row.remaining_balance_sun === undefined ? null : String(row.remaining_balance_sun),
      breaker_tripped: Boolean(row.breaker_tripped),
      breaker_reason: (row.breaker_reason as string | null) ?? null,
      note: (row.note as string | null) ?? null,
    })),
  })
}
