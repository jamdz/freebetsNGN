import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buildPagination, parsePagination } from '@/lib/admin-pagination'
import { queueNotification } from '@/lib/notifications'
import { isZeroTronAddress, normalizeTronAddress } from '@/lib/tron/address'
import { MAX_PAYOUT_SUN, toWholeBigInt } from '@/lib/tron/amount'
import { getTronNetwork } from '@/lib/server/tron/config'
import { isTronContractAddress } from '@/lib/server/tron/rpc'
import { loadTronSettings, type TronPayoutSettings } from '@/lib/server/tron/settings'
import { resolveTronRate } from '@/lib/server/tron/rate'
import { quoteEstimate, quoteRateFields } from '@/lib/server/tron/payout'
import { createWithdrawalParams } from '@/lib/tron/withdrawal-rpc'

const schema = z.object({
  method: z.enum(['airtime', 'bank', 'tron']),
  amount: z.number().int().positive(),
  network: z.enum(['MTN', 'Airtel', 'Glo', '9mobile']).optional(),
  phone_number: z.string().optional(),
  bank_name: z.string().optional(),
  account_number: z.string().optional(),
  account_name: z.string().optional(),
  name_match: z.boolean().optional(),
  tron_address: z.string().optional(),
})
const phone = /^(?:0(?:70|80|81|90|91)\d{8}|\+234(?:70|80|81|90|91)\d{8})$/

export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { page, pageSize, from, to } = parsePagination(new URL(request.url).searchParams, { defaultSize: 10, allowed: [10, 25, 50] })
  const { data, count, error } = await supabase
    .from('withdrawals')
    .select('id,method,amount_naira,fee_naira,status,reference,created_at,reject_reason,processed_at', { count: 'exact' })
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .range(from, to)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({
    withdrawals: (data ?? []).map((row) => ({
      id: row.id,
      method: row.method,
      amount: row.amount_naira,
      fee: row.fee_naira,
      status: row.status,
      reference: row.reference,
      created_at: row.created_at,
      reason: row.reject_reason,
      expected_at: row.processed_at,
    })),
    pagination: buildPagination(page, pageSize, count ?? 0),
  })
}

type TronReviewReason = 'new_address' | 'above_review_threshold' | null

type TronCheck =
  | { ok: false; response: NextResponse }
  | { ok: true; network: 'nile' | 'mainnet'; address: string; estimateSun: bigint; rateFields: ReturnType<typeof quoteRateFields>; isNewAddress: boolean; reviewReason: TronReviewReason }

/** Start of the current day in Africa/Lagos (UTC+1, no DST) as an ISO timestamp. */
function lagosDayStartIso(now = new Date()): string {
  const lagos = new Date(now.getTime() + 60 * 60 * 1000)
  return new Date(Date.UTC(lagos.getUTCFullYear(), lagos.getUTCMonth(), lagos.getUTCDate()) - 60 * 60 * 1000).toISOString()
}

async function dailyTronLimitError(db: ReturnType<typeof createAdminClient>, userId: string, amount: number, settings: TronPayoutSettings): Promise<string | null> {
  const perUser = toWholeBigInt(settings.per_user_daily_ngn)
  const global = toWholeBigInt(settings.global_daily_ngn)
  if (!perUser && !global) return null
  const since = lagosDayStartIso()
  const sum = (rows: Array<{ amount_naira: unknown }> | null) => (rows ?? []).reduce((total, row) => total + (toWholeBigInt(row.amount_naira) ?? 0n), 0n)
  if (perUser) {
    const { data, error } = await db.from('withdrawals').select('amount_naira').eq('user_id', userId).eq('method', 'tron').neq('status', 'rejected').gte('created_at', since)
    if (error) return 'Unable to verify your daily TRX limit right now. Try again shortly.'
    if (sum(data) + BigInt(amount) > perUser) return `This would pass your daily TRX withdrawal limit of ₦${perUser.toString()}.`
  }
  if (global) {
    const { data, error } = await db.from('withdrawals').select('amount_naira').eq('method', 'tron').neq('status', 'rejected').gte('created_at', since)
    if (error) return 'Unable to verify the TRX payout limit right now. Try again shortly.'
    if (sum(data) + BigInt(amount) > global) return 'TRX payouts have reached today\u2019s limit. Try again tomorrow.'
  }
  return null
}

async function prepareTronRequest(userId: string, amount: number, rawAddress: string | undefined): Promise<TronCheck> {
  const address = normalizeTronAddress(rawAddress)
  if (!address) return { ok: false, response: NextResponse.json({ error: 'Enter a valid TRON (TRX) wallet address.' }, { status: 400 }) }
  if (isZeroTronAddress(address)) return { ok: false, response: NextResponse.json({ error: 'This wallet address cannot receive payouts.' }, { status: 400 }) }

  let network: 'nile' | 'mainnet'
  try {
    network = getTronNetwork()
  } catch {
    return { ok: false, response: NextResponse.json({ error: 'TRX withdrawals are temporarily unavailable.' }, { status: 503 }) }
  }

  const db = createAdminClient()
  const settings = await loadTronSettings(db)
  if (!settings) return { ok: false, response: NextResponse.json({ error: 'TRX withdrawals are temporarily unavailable.' }, { status: 503 }) }
  if (settings.paused) return { ok: false, response: NextResponse.json({ error: 'TRX payouts are paused right now. Try again later.' }, { status: 503 }) }

  const maxPerWithdrawal = toWholeBigInt(settings.max_per_withdrawal_ngn)
  if (maxPerWithdrawal && BigInt(amount) > maxPerWithdrawal) {
    return { ok: false, response: NextResponse.json({ error: `The most you can withdraw in one TRX payout is \u20a6${maxPerWithdrawal.toString()}.` }, { status: 400 }) }
  }
  const limitError = await dailyTronLimitError(db, userId, amount, settings)
  if (limitError) return { ok: false, response: NextResponse.json({ error: limitError }, { status: 400 }) }

  const [walletResult, blockedResult, contractResult] = await Promise.all([
    db.from('tron_payout_wallet').select('address').eq('id', true).maybeSingle(),
    db.from('tron_blocked_addresses').select('address').eq('address', address).maybeSingle(),
    isTronContractAddress(network, address).catch(() => null),
  ])
  if (walletResult.data?.address === address) {
    return { ok: false, response: NextResponse.json({ error: 'You cannot withdraw to the payout wallet address.' }, { status: 400 }) }
  }
  if (blockedResult.data) {
    return { ok: false, response: NextResponse.json({ error: 'This wallet address cannot be used for payouts.' }, { status: 400 }) }
  }
  if (contractResult === null) {
    return { ok: false, response: NextResponse.json({ error: 'Unable to verify the TRON address right now. Try again shortly.' }, { status: 503 }) }
  }
  if (contractResult) {
    return { ok: false, response: NextResponse.json({ error: 'Smart-contract addresses cannot receive TRX payouts.' }, { status: 400 }) }
  }

  const resolved = await resolveTronRate(db, settings, { allowFetch: true })
  if ('error' in resolved) return { ok: false, response: NextResponse.json({ error: resolved.error }, { status: 503 }) }

  let estimateSun: bigint
  try {
    estimateSun = quoteEstimate(BigInt(amount), resolved.rate)
  } catch {
    return { ok: false, response: NextResponse.json({ error: 'Unable to quote this amount in TRX.' }, { status: 400 }) }
  }
  if (estimateSun <= 0n) return { ok: false, response: NextResponse.json({ error: 'This amount is too small for a TRX payout.' }, { status: 400 }) }
  if (estimateSun > MAX_PAYOUT_SUN) return { ok: false, response: NextResponse.json({ error: 'This amount is too large for a single TRX payout.' }, { status: 400 }) }

  // An address only counts as known after a TRX payout to it was paid successfully for this user.
  const { data: previousItems } = await db.from('tron_payout_items').select('withdrawal_id').eq('user_id', userId).eq('address', address).limit(100)
  let isNewAddress = true
  const previousIds = (previousItems ?? []).map((row) => row.withdrawal_id as string)
  if (previousIds.length) {
    const { data: paid } = await db.from('withdrawals').select('id').in('id', previousIds).eq('status', 'sent').limit(1)
    isNewAddress = !(paid?.length)
  }

  const threshold = toWholeBigInt(settings.review_threshold_ngn)
  const aboveReviewThreshold = Boolean(threshold && threshold > 0n && BigInt(amount) >= threshold)
  const reviewReason: TronReviewReason = isNewAddress ? 'new_address' : aboveReviewThreshold ? 'above_review_threshold' : null

  return { ok: true, network, address, estimateSun, rateFields: quoteRateFields(resolved.rate), isNewAddress, reviewReason }
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const key = request.headers.get('Idempotency-Key')
  if (!key) return NextResponse.json({ error: 'Idempotency-Key is required.' }, { status: 400 })
  const input = await request.json().catch(() => null)
  const body = schema.safeParse(input)
  if (!body.success) return NextResponse.json({ error: 'Invalid withdrawal request.' }, { status: 400 })

  if (body.data.method === 'airtime' && (!body.data.network || !body.data.phone_number || !phone.test(body.data.phone_number.replace(/\s/g, '')))) {
    return NextResponse.json({ error: 'Enter a valid Nigerian mobile number and network.' }, { status: 400 })
  }
  if (body.data.method === 'bank' && (!/^\d{10}$/.test(body.data.account_number ?? '') || !body.data.bank_name || !body.data.account_name || body.data.name_match !== true)) {
    return NextResponse.json({ error: 'Verify and confirm the bank account before withdrawing.' }, { status: 400 })
  }

  let tron: Extract<TronCheck, { ok: true }> | null = null
  if (body.data.method === 'tron') {
    if (body.data.amount < 1) return NextResponse.json({ error: 'Enter a whole-naira amount.' }, { status: 400 })
    const check = await prepareTronRequest(user.id, body.data.amount, body.data.tron_address)
    if (!check.ok) return check.response
    tron = check
  }

  const { data, error } = await supabase.rpc('create_withdrawal', createWithdrawalParams({
    userId: user.id,
    method: body.data.method,
    amount: body.data.amount,
    network: body.data.network ?? null,
    phoneNumber: body.data.phone_number ?? null,
    bankName: body.data.bank_name ?? null,
    accountNumber: tron ? tron.address : body.data.account_number ?? null,
    accountName: body.data.account_name ?? null,
    nameMatch: body.data.name_match ?? null,
    idempotencyKey: key,
  }))
  if (error) {
    if (error.message.includes('withdrawals_method_check')) return NextResponse.json({ error: 'TRX withdrawals are temporarily unavailable.' }, { status: 503 })
    return NextResponse.json({ error: error.message }, { status: 409 })
  }
  const result = (Array.isArray(data) ? data[0] : data) as { id?: string; reference?: string; status?: string; expected?: string; fee?: number; idempotent?: boolean; error?: string } | null
  if (result?.error) return NextResponse.json({ error: result.error }, { status: 400 })
  if (!result?.id) return NextResponse.json({ error: 'Unable to create withdrawal.' }, { status: 500 })

  if (tron && !result.idempotent) {
    const db = createAdminClient()
    const status = tron.reviewReason ? 'manual_review' : 'awaiting_approval'
    const { error: itemError } = await db.from('tron_payout_items').update({
      network: tron.network,
      is_new_address: tron.isNewAddress,
      status,
      review_reason: tron.reviewReason,
      estimate_trx_sun: tron.estimateSun.toString(),
      ...tron.rateFields,
      updated_at: new Date().toISOString(),
    }).eq('withdrawal_id', result.id)
    if (itemError) console.error('[withdrawals] tron item quote save failed', { withdrawalId: result.id, message: itemError.message })
    if (tron.isNewAddress) {
      await queueNotification('withdrawal_tron_new_address', user.id, { amount: body.data.amount, reference: result.reference })
    }
    return NextResponse.json({
      id: result.id,
      reference: result.reference,
      status: result.status ?? 'pending',
      fee: result.fee,
      method: 'tron',
      tron: {
        address: tron.address,
        network: tron.network,
        estimate_trx_sun: tron.estimateSun.toString(),
        review_required: Boolean(tron.reviewReason),
      },
    }, { status: 201 })
  }

  return NextResponse.json({ id: result.id, reference: result.reference, status: result.status, expected: result.expected }, { status: 201 })
}
