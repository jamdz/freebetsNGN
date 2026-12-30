import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buildPagination, parsePagination } from '@/lib/admin-pagination'
import { queueNotification } from '@/lib/notifications'
import { createWithdrawalParams } from '@/lib/tron/withdrawal-rpc'
import { requestTronWithdrawal } from '@/lib/server/tron/requests'
import { DEFAULT_EXPLORER_BASE, loadTronSettings } from '@/lib/server/tron/settings'
import { getTronNetwork } from '@/lib/server/tron/config'

export const runtime = 'nodejs'

const schema = z.object({
  method: z.enum(['airtime', 'bank']),
  amount: z.number().int().positive(),
  network: z.enum(['MTN', 'Airtel', 'Glo', '9mobile']).optional(),
  phone_number: z.string().optional(),
  bank_name: z.string().optional(),
  account_number: z.string().optional(),
  account_name: z.string().optional(),
  name_match: z.boolean().optional(),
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

  const rows = data ?? []
  const tronIds = rows.filter((row) => row.method === 'tron').map((row) => row.id as string)
  const tronByWithdrawal = new Map<string, Record<string, unknown>>()
  let explorerBase: string | null = null
  if (tronIds.length) {
    const admin = createAdminClient()
    const [items, settings] = await Promise.all([
      admin.from('tron_payout_items').select('withdrawal_id,network,status,address,estimate_trx_sun,final_trx_sun,txid,sent_at').in('withdrawal_id', tronIds),
      loadTronSettings(admin),
    ])
    let network: 'nile' | 'mainnet' = 'nile'
    try { network = getTronNetwork() } catch { /* default to nile explorer */ }
    explorerBase = settings?.explorer_base?.trim() || DEFAULT_EXPLORER_BASE[network]
    for (const item of items.data ?? []) {
      const base = settings?.explorer_base?.trim() || DEFAULT_EXPLORER_BASE[(item.network as 'nile' | 'mainnet') ?? network] || DEFAULT_EXPLORER_BASE[network]
      const txid = (item.txid as string | null) ?? null
      tronByWithdrawal.set(item.withdrawal_id as string, {
        status: item.status,
        network: item.network,
        address: item.address,
        estimate_trx_sun: item.estimate_trx_sun != null ? String(item.estimate_trx_sun) : null,
        final_trx_sun: item.final_trx_sun != null ? String(item.final_trx_sun) : null,
        txid,
        explorer_url: txid ? `${base}${encodeURIComponent(txid)}` : null,
      })
    }
  }

  return NextResponse.json({
    withdrawals: rows.map((row) => ({
      id: row.id,
      method: row.method,
      amount: row.amount_naira,
      fee: row.fee_naira,
      status: row.status,
      reference: row.reference,
      created_at: row.created_at,
      reason: row.reject_reason,
      expected_at: row.processed_at,
      tron: tronByWithdrawal.get(row.id as string) ?? null,
    })),
    explorer_base: explorerBase,
    pagination: buildPagination(page, pageSize, count ?? 0),
  })
}

export async function POST(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const key = request.headers.get('Idempotency-Key')
  if (!key) return NextResponse.json({ error: 'Idempotency-Key is required.' }, { status: 400 })
  const input = await request.json().catch(() => null)

  if (input && typeof input === 'object' && (input as { method?: unknown }).method === 'tron') {
    const result = await requestTronWithdrawal({
      db: createAdminClient(),
      userId: user.id,
      idempotencyKey: key,
      input,
      notify: queueNotification,
    })
    if (!result.ok) return NextResponse.json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, { status: result.status })
    return NextResponse.json(result.body, { status: result.status })
  }

  const body = schema.safeParse(input)
  if (!body.success) return NextResponse.json({ error: 'Invalid withdrawal request.' }, { status: 400 })

  if (body.data.method === 'airtime' && (!body.data.network || !body.data.phone_number || !phone.test(body.data.phone_number.replace(/\s/g, '')))) {
    return NextResponse.json({ error: 'Enter a valid Nigerian mobile number and network.' }, { status: 400 })
  }
  if (body.data.method === 'bank' && (!/^\d{10}$/.test(body.data.account_number ?? '') || !body.data.bank_name || !body.data.account_name || body.data.name_match !== true)) {
    return NextResponse.json({ error: 'Verify and confirm the bank account before withdrawing.' }, { status: 400 })
  }

  const { data, error } = await supabase.rpc('create_withdrawal', createWithdrawalParams({
    userId: user.id,
    method: body.data.method,
    amount: body.data.amount,
    network: body.data.network ?? null,
    phoneNumber: body.data.phone_number ?? null,
    bankName: body.data.bank_name ?? null,
    accountNumber: body.data.account_number ?? null,
    accountName: body.data.account_name ?? null,
    nameMatch: body.data.name_match ?? null,
    idempotencyKey: key,
  }))
  if (error) return NextResponse.json({ error: error.message }, { status: 409 })
  const result = (Array.isArray(data) ? data[0] : data) as { id?: string; reference?: string; status?: string; expected?: string; fee?: number; idempotent?: boolean; error?: string } | null
  if (result?.error) return NextResponse.json({ error: result.error }, { status: 400 })
  if (!result?.id) return NextResponse.json({ error: 'Unable to create withdrawal.' }, { status: 500 })
  return NextResponse.json({ id: result.id, reference: result.reference, status: result.status, expected: result.expected }, { status: 201 })
}
