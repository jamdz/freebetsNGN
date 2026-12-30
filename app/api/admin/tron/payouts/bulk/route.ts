import { NextResponse } from 'next/server'
import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminWrite } from '@/lib/admin-tron'
import { queueNotification } from '@/lib/notifications'
import { bulkApproveTronPayouts, MAX_BULK_APPROVE } from '@/lib/server/tron/queue'

export const runtime = 'nodejs'

const schema = z.object({
  withdrawal_ids: z.array(z.string().min(1)).min(1).max(MAX_BULK_APPROVE),
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
}).strict()

export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: `Select between 1 and ${MAX_BULK_APPROVE} payouts to approve.` }, { status: 400 })
  }

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response
  const { db, email } = auth

  const result = await bulkApproveTronPayouts(db, parsed.data.withdrawal_ids, email)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })

  for (const item of result.approved) {
    await writeAudit(db, 'tron_payout_approve', 'withdrawal', item.withdrawalId, {
      address: item.address,
      amount_naira: item.amountNaira,
      reference: item.reference,
      trx_sun: item.trxSun,
      new_address: item.isNewAddress,
      bulk: true,
    })
    if (item.userId) {
      await queueNotification('tron_withdrawal_approved', item.userId, {
        amount: item.amountNaira,
        reference: item.reference,
      })
    }
  }
  await writeAudit(db, 'tron_payout_bulk_approve', 'tron_payout_items', null, {
    requested: parsed.data.withdrawal_ids.length,
    approved: result.approved.length,
    failed: result.failed.length,
  })

  return NextResponse.json({ ok: true, approved: result.approved, failed: result.failed })
}
