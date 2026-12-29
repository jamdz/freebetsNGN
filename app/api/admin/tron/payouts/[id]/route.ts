import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { sendTronPayout } from '@/lib/server/tron/payout'

const schema = z.object({ admin_password: z.string().min(1), action: z.enum(['confirm', 'send']) }).strict()

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const withdrawalId = (await params).id
  const db = auth.supabase
  const admin = process.env.ADMIN_EMAIL ?? 'admin'

  if (parsed.data.action === 'confirm') {
    const { data: withdrawal, error: withdrawalError } = await db.from('withdrawals').select('id,method,status').eq('id', withdrawalId).maybeSingle()
    if (withdrawalError) return NextResponse.json({ error: 'Unable to load the withdrawal.' }, { status: 500 })
    if (!withdrawal) return NextResponse.json({ error: 'Withdrawal not found.' }, { status: 404 })
    if (withdrawal.method !== 'tron') return NextResponse.json({ error: 'This withdrawal is not a TRX payout.' }, { status: 400 })

    const { data: item, error: itemError } = await db.from('tron_payout_items').select('withdrawal_id,status,review_reason').eq('withdrawal_id', withdrawalId).maybeSingle()
    if (itemError || !item) return NextResponse.json({ error: 'TRX payout details are missing for this withdrawal.' }, { status: 409 })
    if (item.status !== 'manual_review') return NextResponse.json({ error: 'This payout is not waiting for manual review.' }, { status: 409 })

    let nextStatus: 'awaiting_approval' | 'approved'
    if (withdrawal.status === 'pending' || withdrawal.status === 'on_hold') nextStatus = 'awaiting_approval'
    else if (withdrawal.status === 'approved') nextStatus = 'approved'
    else return NextResponse.json({ error: 'This withdrawal is no longer open for review.' }, { status: 409 })

    const now = new Date().toISOString()
    const { error: updateError } = await db.from('tron_payout_items').update({
      status: nextStatus,
      review_reason: null,
      review_resolved_at: now,
      review_resolved_by: admin,
      rate_override_approved: withdrawal.status === 'approved' && item.review_reason === 'rate_deviation',
      updated_at: now,
    }).eq('withdrawal_id', withdrawalId)
    if (updateError) return NextResponse.json({ error: 'Unable to confirm the review.' }, { status: 500 })

    await writeAudit(db, 'tron_payout_confirm', 'withdrawal', withdrawalId, { next_status: nextStatus, review_reason: item.review_reason })
    return NextResponse.json({ ok: true, status: nextStatus })
  }

  const result = await sendTronPayout(withdrawalId, { actor: admin, db })
  await writeAudit(db, 'tron_payout_send', 'withdrawal', withdrawalId, result.ok ? { status: result.status, txid: result.txid ?? null } : { code: result.code })
  if (result.ok) return NextResponse.json({ result })
  const status = result.code === 'broadcast_failed' || result.code === 'chain_failed' ? 502 : 409
  return NextResponse.json({ error: result.error, code: result.code, trx_sun: result.trxSun ?? null }, { status })
}
