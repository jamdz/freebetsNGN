import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { queueNotification } from '@/lib/notifications'
import { sendAirtime } from '@/lib/providers/airtime'
import { sendTransfer } from '@/lib/providers/bank'
import { formatTrx } from '@/lib/tron/amount'
import { adminUpdateWithdrawalParams } from '@/lib/tron/withdrawal-rpc'

const schema = z.object({
  action: z.enum(['approve', 'processing', 'mark_sent', 'fail', 'hold', 'retry', 'reject', 'send_api', 'pay_api']),
  reference: z.string().optional(),
  reason: z.string().optional(),
  admin_password: z.string().min(1),
})

type TronItem = { status: string; final_trx_sun: number | string | null; txid: string | null }

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid action' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })
  if (parsed.data.action === 'reject' && (!parsed.data.reason || parsed.data.reason.trim().length < 3)) return NextResponse.json({ error: 'A rejection reason is required.' }, { status: 400 })
  if (parsed.data.action === 'mark_sent' && !parsed.data.reference) return NextResponse.json({ error: 'A provider reference is required.' }, { status: 400 })

  const withdrawalId = (await params).id
  const db = auth.supabase
  const admin = process.env.ADMIN_EMAIL ?? 'admin'
  const { data: withdrawal } = await db
    .from('withdrawals')
    .select('user_id,method,amount_naira,network,phone,account_number,reference,status')
    .eq('id', withdrawalId)
    .maybeSingle()

  if ((parsed.data.action === 'send_api' || parsed.data.action === 'pay_api') && withdrawal?.method === 'tron') {
    return NextResponse.json({ error: 'TRX payouts are sent from TRX payouts, not through the airtime or bank providers.' }, { status: 400 })
  }

  if ((parsed.data.action === 'send_api' || parsed.data.action === 'pay_api') && withdrawal) {
    try {
      if (parsed.data.action === 'send_api') await sendAirtime(withdrawal.network, withdrawal.phone, Number(withdrawal.amount_naira), withdrawal.reference ?? withdrawalId)
      else await sendTransfer({ bankCode: '', accountNumber: withdrawal.account_number, amount: Number(withdrawal.amount_naira), reference: withdrawal.reference ?? withdrawalId }, withdrawal.reference ?? withdrawalId)
    } catch {
      await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({ withdrawalId, action: 'fail', reason: 'Payout provider failed', admin }))
      return NextResponse.json({ error: 'Payout provider failed' }, { status: 502 })
    }
  }

  let tronItem: TronItem | null = null
  if (withdrawal?.method === 'tron') {
    const { data: item, error: itemError } = await db.from('tron_payout_items').select('status,final_trx_sun,txid').eq('withdrawal_id', withdrawalId).maybeSingle()
    if (itemError || !item) return NextResponse.json({ error: 'TRX payout details are missing for this withdrawal.' }, { status: 409 })
    tronItem = item as TronItem
    if (parsed.data.action === 'approve') {
      if (tronItem.status === 'manual_review') return NextResponse.json({ error: 'This TRX payout needs manual review. Confirm the review in TRX payouts first.' }, { status: 409 })
      if (tronItem.status !== 'awaiting_approval' && tronItem.status !== 'approved') return NextResponse.json({ error: 'This TRX payout cannot be approved in its current state.' }, { status: 409 })
    }
  }

  const mappedAction = parsed.data.action === 'send_api' || parsed.data.action === 'pay_api' ? 'mark_sent' : parsed.data.action
  const { data, error } = await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
    withdrawalId,
    action: mappedAction,
    reference: parsed.data.reference ?? null,
    reason: parsed.data.reason ?? null,
    admin,
  }))
  if (error) return NextResponse.json({ error: error.message }, { status: 409 })
  const payload = (Array.isArray(data) ? data[0] : data) as { error?: string } | null
  if (payload?.error) return NextResponse.json({ error: payload.error }, { status: 409 })

  if (withdrawal?.method === 'tron' && tronItem) {
    const now = new Date().toISOString()
    const patch: Record<string, unknown> = { updated_at: now }
    if (parsed.data.action === 'approve') patch.status = 'approved'
    else if (parsed.data.action === 'reject' && tronItem.status !== 'sent') patch.status = 'cancelled'
    else if (parsed.data.action === 'retry') { patch.status = 'approved'; patch.last_error = null }
    else if (parsed.data.action === 'fail') patch.status = 'failed'
    else if (parsed.data.action === 'mark_sent') { patch.status = 'sent'; patch.txid = parsed.data.reference; patch.sent_at = now; patch.last_error = null }
    if (Object.keys(patch).length > 1) {
      const { error: itemUpdateError } = await db.from('tron_payout_items').update(patch).eq('withdrawal_id', withdrawalId)
      if (itemUpdateError) console.error('[withdrawals] tron item sync failed', { withdrawalId, action: parsed.data.action, message: itemUpdateError.message })
    }
  }

  await writeAudit(db, `withdrawal_${parsed.data.action}`, 'withdrawal', withdrawalId, { details: parsed.data.reason ?? null })

  if (withdrawal?.user_id && (parsed.data.action === 'mark_sent' || parsed.data.action === 'reject')) {
    if (withdrawal.method === 'tron') {
      const event = parsed.data.action === 'mark_sent' ? 'withdrawal_tron_sent' : 'withdrawal_tron_rejected'
      const trxSun = tronItem?.final_trx_sun
      await queueNotification(event, withdrawal.user_id, {
        amount: parsed.data.action === 'mark_sent' && trxSun ? `${formatTrx(trxSun)} TRX` : withdrawal.amount_naira,
        reason: parsed.data.reason ?? null,
        reference: parsed.data.action === 'mark_sent' ? (parsed.data.reference ?? tronItem?.txid ?? withdrawal.reference) : (withdrawal.reference ?? null),
      })
    } else {
      const event = parsed.data.action === 'mark_sent'
        ? (withdrawal.method === 'airtime' ? 'withdrawal_airtime_sent' : 'withdrawal_bank_paid')
        : (withdrawal.method === 'airtime' ? 'withdrawal_airtime_rejected' : 'withdrawal_bank_rejected')
      await queueNotification(event, withdrawal.user_id, {
        amount: withdrawal.amount_naira,
        reason: parsed.data.reason ?? null,
        reference: parsed.data.reference ?? null,
      })
    }
  }

  return NextResponse.json({ withdrawal: data })
}
