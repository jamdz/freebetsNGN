import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import type { NotificationEvent } from '@/lib/notifications'
import { MAX_PAYOUT_SUN, quoteSunForNaira, toWholeBigInt } from '@/lib/tron/amount'
import { checkTronAddressPolicy, validateTronAddressFormat } from '@/lib/tron/payout-address'
import { evaluateTronCaps, lagosDayStartIso } from '@/lib/tron/payout-rules'
import { createWithdrawalParams } from '@/lib/tron/withdrawal-rpc'
import { parseTronWithdrawalInput } from '@/lib/tron/withdrawal-input'
import { canUseTronNetwork, getTronNetwork, type TronNetwork } from './config'
import { isTronContractAddress } from './rpc'
import { loadTronSettings } from './settings'
import { resolveTronRate } from './rate'
import { getPublicWallet, type PublicTronWallet } from './wallet'

type Db = ReturnType<typeof createAdminClient>
type Notify = (event: NotificationEvent, userId: string, payload: Record<string, unknown>) => Promise<void>

export type TronRequestResult =
  | { ok: true; status: number; body: Record<string, unknown> }
  | { ok: false; status: number; error: string; code?: string }

type TodayTotals = { userToday: bigint; globalToday: bigint }

/** Sums today's (Africa/Lagos) non-rejected TRX withdrawals for the user and globally. */
async function loadTodayTotals(db: Db, userId: string, sinceIso: string): Promise<TodayTotals | { error: string }> {
  const { data, error } = await db
    .from('withdrawals')
    .select('user_id,amount_naira,status')
    .eq('method', 'tron')
    .gte('created_at', sinceIso)
  if (error) return { error: 'Unable to verify TRX payout limits right now. Try again shortly.' }
  let userToday = 0n
  let globalToday = 0n
  for (const row of data ?? []) {
    if (row.status === 'rejected') continue
    const amount = toWholeBigInt(row.amount_naira)
    if (!amount) continue
    globalToday += amount
    if (row.user_id === userId) userToday += amount
  }
  return { userToday, globalToday }
}

export async function requestTronWithdrawal(args: {
  db: Db
  userId: string
  idempotencyKey: string | null | undefined
  input: unknown
  notify: Notify
  now?: Date
}): Promise<TronRequestResult> {
  const { db, userId, notify } = args
  const now = args.now ?? new Date()
  const key = typeof args.idempotencyKey === 'string' ? args.idempotencyKey.trim() : ''
  if (!key) return { ok: false, status: 400, error: 'Idempotency-Key is required.' }

  const parsed = parseTronWithdrawalInput(args.input)
  if (!parsed.ok) return { ok: false, status: 400, error: parsed.error }
  const input = parsed.value
  const amountNaira = BigInt(input.amount_ngn)

  const format = validateTronAddressFormat(input.address)
  if (!format.ok) return { ok: false, status: 400, error: format.error }
  const address = format.address

  let network: TronNetwork
  try {
    network = getTronNetwork()
  } catch {
    return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
  }
  // Mainnet requests are refused outside Vercel Production, so a preview can never debit a user for a mainnet payout.
  if (!canUseTronNetwork(network)) {
    return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
  }

  const settings = await loadTronSettings(db)
  if (!settings) return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
  if (settings.paused) return { ok: false, status: 503, error: 'TRX payouts are paused right now. Try again later.' }

  let wallet: PublicTronWallet
  try {
    wallet = await getPublicWallet(db)
  } catch {
    return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
  }
  if (!wallet.configured || !wallet.address) {
    return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
  }

  const maxPerWithdrawal = toWholeBigInt(settings.max_per_withdrawal_ngn)
  const perUserDaily = toWholeBigInt(settings.per_user_daily_ngn)
  const globalDaily = toWholeBigInt(settings.global_daily_ngn)

  const singleCap = evaluateTronCaps({
    amountNaira,
    maxPerWithdrawalNgn: maxPerWithdrawal,
    perUserDailyNgn: null,
    globalDailyNgn: null,
    userTodayNaira: 0n,
    globalTodayNaira: 0n,
  })
  if (!singleCap.ok) return { ok: false, status: 400, error: singleCap.error, code: singleCap.code }

  if ((perUserDaily && perUserDaily > 0n) || (globalDaily && globalDaily > 0n)) {
    const totals = await loadTodayTotals(db, userId, lagosDayStartIso(now))
    if ('error' in totals) return { ok: false, status: 503, error: totals.error }
    const dailyCap = evaluateTronCaps({
      amountNaira,
      maxPerWithdrawalNgn: maxPerWithdrawal,
      perUserDailyNgn: perUserDaily,
      globalDailyNgn: globalDaily,
      userTodayNaira: totals.userToday,
      globalTodayNaira: totals.globalToday,
    })
    if (!dailyCap.ok) return { ok: false, status: 400, error: dailyCap.error, code: dailyCap.code }
  }

  const blocked = await db.from('tron_blocked_addresses').select('address').eq('address', address).maybeSingle()
  if (blocked.error) return { ok: false, status: 503, error: 'Unable to verify the TRON address right now. Try again shortly.' }
  const prePolicy = checkTronAddressPolicy(address, {
    payoutWalletAddress: wallet.address,
    blocklisted: Boolean(blocked.data),
    isContract: false,
  })
  if (!prePolicy.ok) return { ok: false, status: 400, error: prePolicy.error, code: prePolicy.code }

  const isContract = await isTronContractAddress(network, address).catch(() => null)
  if (isContract === null) {
    return { ok: false, status: 503, error: 'Unable to verify the TRON address right now. Try again shortly.' }
  }
  const policy = checkTronAddressPolicy(address, { payoutWalletAddress: wallet.address, blocklisted: false, isContract })
  if (!policy.ok) return { ok: false, status: 400, error: policy.error, code: policy.code }

  const resolved = await resolveTronRate(db, settings, { allowFetch: true, now: now.getTime() })
  if ('error' in resolved) return { ok: false, status: 503, error: resolved.error }

  let estimateSun: bigint
  try {
    estimateSun = quoteSunForNaira(amountNaira, resolved.rate.ngnPerTrxMicro)
  } catch {
    return { ok: false, status: 400, error: 'Unable to quote this amount in TRX.' }
  }
  if (estimateSun <= 0n) return { ok: false, status: 400, error: 'This amount is too small for a TRX payout.' }
  if (estimateSun > MAX_PAYOUT_SUN) return { ok: false, status: 400, error: 'This amount is too large for a single TRX payout.' }

  // A wallet only stops being new once a payout to it was actually sent for this user.
  const sent = await db
    .from('tron_payout_items')
    .select('withdrawal_id')
    .eq('user_id', userId)
    .eq('address', address)
    .eq('status', 'sent')
    .limit(1)
  if (sent.error) return { ok: false, status: 503, error: 'Unable to check this wallet address right now. Try again shortly.' }
  const isNewAddress = !(sent.data && sent.data.length > 0)

  const { data, error } = await db.rpc('create_withdrawal', createWithdrawalParams({
    userId,
    method: 'tron',
    amount: input.amount_ngn,
    network: null,
    phoneNumber: null,
    bankName: null,
    accountNumber: address,
    accountName: null,
    nameMatch: false,
    idempotencyKey: key,
  }))
  if (error) {
    if (error.message?.includes('withdrawals_method_check')) {
      return { ok: false, status: 503, error: 'TRX withdrawals are temporarily unavailable.' }
    }
    return { ok: false, status: 409, error: error.message || 'Unable to create withdrawal.' }
  }
  const result = (Array.isArray(data) ? data[0] : data) as
    | { id?: string; reference?: string; status?: string; fee?: number; idempotent?: boolean; error?: string }
    | null
  if (result?.error) return { ok: false, status: 400, error: result.error }
  if (!result?.id) return { ok: false, status: 500, error: 'Unable to create withdrawal.' }

  if (result.idempotent) {
    const { data: existing } = await db
      .from('tron_payout_items')
      .select('address,network,status,is_new_address,estimate_trx_sun,quote_ngn_per_trx_micro,quote_rate_source,quote_rate_at')
      .eq('withdrawal_id', result.id)
      .maybeSingle()
    return {
      ok: true,
      status: 201,
      body: {
        id: result.id,
        reference: result.reference,
        status: result.status ?? 'pending',
        method: 'tron',
        idempotent: true,
        tron: existing
          ? {
              address: existing.address,
              network: existing.network,
              item_status: existing.status,
              estimate_trx_sun: String(existing.estimate_trx_sun ?? '0'),
              ngn_per_trx_micro: existing.quote_ngn_per_trx_micro != null ? Number(existing.quote_ngn_per_trx_micro) : null,
              rate_source: existing.quote_rate_source ?? null,
              rate_at: existing.quote_rate_at ?? null,
              is_new_address: Boolean(existing.is_new_address),
              review_required: true,
            }
          : null,
      },
    }
  }

  const ngnPerTrxMicro = Number(resolved.rate.ngnPerTrxMicro)
  const { error: itemError } = await db
    .from('tron_payout_items')
    .update({
      network,
      is_new_address: isNewAddress,
      status: 'awaiting_approval',
      review_reason: null,
      estimate_trx_sun: estimateSun.toString(),
      quote_ngn_per_trx_micro: ngnPerTrxMicro,
      quote_usd_per_trx_micro: Number(resolved.rate.usdPerTrxMicro),
      quote_rate_source: resolved.rate.source,
      quote_rate_at: resolved.rate.at,
      updated_at: now.toISOString(),
    })
    .eq('withdrawal_id', result.id)
  if (itemError) {
    console.error('[withdrawals] tron item quote save failed', { withdrawalId: result.id, message: itemError.message })
  }

  if (isNewAddress) {
    await notify('withdrawal_tron_new_address', userId, {
      amount: input.amount_ngn,
      reference: result.reference,
      address,
    })
  }

  return {
    ok: true,
    status: 201,
    body: {
      id: result.id,
      reference: result.reference,
      status: result.status ?? 'pending',
      fee: result.fee,
      method: 'tron',
      tron: {
        address,
        network,
        estimate_trx_sun: estimateSun.toString(),
        ngn_per_trx_micro: ngnPerTrxMicro,
        rate_source: resolved.rate.source,
        rate_at: resolved.rate.at,
        is_new_address: isNewAddress,
        review_required: true,
      },
    },
  }
}
