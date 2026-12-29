import { NextResponse } from 'next/server'
import { requireAdminApi, serverError } from '@/lib/admin-api'
import { buildPagination, parsePagination } from '@/lib/admin-pagination'

function getLagosTodayRange(now = new Date()) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Lagos', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const part = (type: string) => parts.find((value) => value.type === type)?.value ?? ''
  const start = new Date(`${part('year')}-${part('month')}-${part('day')}T00:00:00+01:00`)
  return { start: start.toISOString(), end: new Date(start.getTime() + 24 * 60 * 60 * 1000).toISOString() }
}

function aggregateAmounts(rows: Array<{ amount_naira: number | string }>) {
  return { count: rows.length, sum: rows.reduce((total, row) => total + Number(row.amount_naira ?? 0), 0) }
}

export async function GET(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response

  const params = new URL(request.url).searchParams
  const { page, pageSize, from, to } = parsePagination(params, { defaultSize: 10, allowed: [10, 25, 50] })
  const method = params.get('method')
  const status = params.get('status')
  const q = params.get('q')?.replace(/[%,*]/g, '').trim()
  const { start, end } = getLagosTodayRange()
  let query = auth.supabase.from('withdrawals').select('id,method,amount_naira,fee_naira,status,reference,created_at,source_breakdown,bank_name,account_number,account_name,network,phone,user:profiles!withdrawals_user_id_fkey(nickname,email)', { count: 'exact' }).order('created_at', { ascending: false }).range(from, to)
  if (method) query = query.eq('method', method.toLowerCase())
  if (status) query = query.eq('status', status.toLowerCase())
  if (q) query = query.or(`reference.ilike.%${q}%`)

  const [listResult, sentResult, failedResult] = await Promise.all([
    query,
    auth.supabase.from('withdrawals').select('amount_naira').eq('status', 'sent').gte('processed_at', start).lt('processed_at', end),
    auth.supabase.from('withdrawals').select('amount_naira').eq('status', 'failed').gte('processed_at', start).lt('processed_at', end),
  ])
  if (listResult.error || sentResult.error || failedResult.error) return serverError()

  const tronIds = (listResult.data ?? []).filter((row) => row.method === 'tron').map((row) => row.id as string)
  const tronItems = new Map<string, { status: string; review_reason: string | null }>()
  if (tronIds.length) {
    const { data: items } = await auth.supabase.from('tron_payout_items').select('withdrawal_id,status,review_reason').in('withdrawal_id', tronIds)
    for (const item of items ?? []) tronItems.set(item.withdrawal_id as string, { status: item.status as string, review_reason: (item.review_reason as string | null) ?? null })
  }

  const rows = (listResult.data ?? []).map((row) => ({ ...row, amount: row.amount_naira, fee: row.fee_naira, tron_item: tronItems.get(row.id as string) ?? null }))
  const sent = aggregateAmounts(sentResult.data ?? [])
  const failed = aggregateAmounts(failedResult.data ?? [])
  const summary = {
    pending_airtime_count: rows.filter((row) => row.method === 'airtime' && row.status === 'pending').length,
    pending_airtime_sum: rows.filter((row) => row.method === 'airtime' && row.status === 'pending').reduce((total, row) => total + Number(row.amount), 0),
    pending_bank_count: rows.filter((row) => row.method === 'bank' && row.status === 'pending').length,
    pending_bank_sum: rows.filter((row) => row.method === 'bank' && row.status === 'pending').reduce((total, row) => total + Number(row.amount), 0),
    pending_tron_count: rows.filter((row) => row.method === 'tron' && row.status === 'pending').length,
    pending_tron_sum: rows.filter((row) => row.method === 'tron' && row.status === 'pending').reduce((total, row) => total + Number(row.amount), 0),
    sent_today_count: sent.count,
    sent_today_sum: sent.sum,
    failed_today_count: failed.count,
    failed_today_sum: failed.sum,
  }

  return NextResponse.json({ withdrawals: rows, summary, payout_modes: { airtime: 'Coming with the API configuration update', bank: 'manual', tron: 'TRX (TRON) — approve, then send' }, pagination: buildPagination(page, pageSize, listResult.count ?? 0) })
}

export async function POST() {
  return NextResponse.json({ error: 'Use the action endpoint' }, { status: 405 })
}
