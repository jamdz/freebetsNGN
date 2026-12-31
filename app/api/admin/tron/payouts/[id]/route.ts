import { NextResponse } from 'next/server'
import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { queueNotification } from '@/lib/notifications'
import { approveTronPayout, blockTronPayoutAddress, rejectTronPayout } from '@/lib/server/tron/queue'
import { sendTronPayout } from '@/lib/server/tron/payout'

export const runtime = 'nodejs'
export const maxDuration = 30

const schema = z.object({
  action: z.enum(['approve', 'reject', 'block_address', 'check_status']),
  reason: z.string().max(500).optional(),
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
}).strict()

// Manual TRX payout queue actions. No on-chain sending happens here: approving only moves
// the payout to 'approved'. Every action needs an admin password plus a fresh TOTP code.
export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid payout action.' }, { status: 400 })

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response
  const { db, email } = auth
  const withdrawalId = (await params).id

  // Re-reads an in-flight broadcast from the chain and finalizes it (sent or failed + refund).
  // It only reconciles a transaction that already exists: it never signs or broadcasts a new one.
  if (parsed.data.action === 'check_status') {
    const { data: rawItem } = await db
      .from('tron_payout_items')
      .select('status,txid,network')
      .eq('withdrawal_id', withdrawalId)
      .maybeSingle()
    const item = rawItem as { status: string; txid: string | null; network: string } | null
    if (!item) return NextResponse.json({ error: 'TRX payout details are missing for this withdrawal.' }, { status: 404 })
    if (item.status === 'sent') return NextResponse.json({ ok: true, status: 'sent', txid: item.txid, message: 'This payout is already marked sent.' })
    if (item.status !== 'sending' || !item.txid) {
      return NextResponse.json({ error: 'Only a payout that is waiting for on-chain confirmation can be checked.' }, { status: 409 })
    }
    const resolvedNetwork = resolveAdminTronNetwork()
    if (!resolvedNetwork.ok) return resolvedNetwork.response
    if (item.network !== resolvedNetwork.network) {
      return NextResponse.json({ error: `This payout was requested for ${item.network}, but this deployment pays on ${resolvedNetwork.network}.` }, { status: 409 })
    }

    const result = await sendTronPayout(withdrawalId, { actor: email, db, manual: true })
    await writeAudit(db, 'tron_payout_check_status', 'withdrawal', withdrawalId, {
      ok: result.ok,
      status: result.ok ? result.status : null,
      code: result.ok ? null : result.code,
      txid: result.txid ?? item.txid,
    })
    if (!result.ok) {
      return NextResponse.json({ error: result.error, code: result.code }, { status: result.code === 'node_unavailable' ? 503 : 409 })
    }
    return NextResponse.json({
      ok: true,
      status: result.status,
      txid: result.txid ?? item.txid,
      message: result.status === 'sent'
        ? 'Confirmed on chain. The payout and withdrawal are marked sent.'
        : result.message ?? 'Not confirmed yet. Wait a moment and check again.',
    })
  }

  if (parsed.data.action === 'approve') {
    const result = await approveTronPayout(db, withdrawalId, email)
    if (!result.ok) return NextResponse.json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, { status: result.status })
    await writeAudit(db, 'tron_payout_approve', 'withdrawal', withdrawalId, {
      address: result.data.address,
      amount_naira: result.data.amountNaira,
      reference: result.data.reference,
      trx_sun: result.data.trxSun,
      new_address: result.data.isNewAddress,
    })
    if (result.data.userId) {
      await queueNotification('tron_withdrawal_approved', result.data.userId, {
        amount: result.data.amountNaira,
        reference: result.data.reference,
      })
    }
    return NextResponse.json({ ok: true, item: result.data })
  }

  if (parsed.data.action === 'reject') {
    const result = await rejectTronPayout(db, withdrawalId, parsed.data.reason, email)
    if (!result.ok) return NextResponse.json({ error: result.error, ...(result.code ? { code: result.code } : {}) }, { status: result.status })
    await writeAudit(db, 'tron_payout_reject', 'withdrawal', withdrawalId, {
      address: result.data.address,
      amount_naira: result.data.amountNaira,
      reference: result.data.reference,
      reason: parsed.data.reason?.trim(),
    })
    if (result.data.userId) {
      await queueNotification('tron_withdrawal_rejected', result.data.userId, {
        amount: result.data.amountNaira,
        reason: parsed.data.reason?.trim() ?? null,
        reference: result.data.reference,
      })
    }
    return NextResponse.json({ ok: true, item: result.data })
  }

  const result = await blockTronPayoutAddress(db, withdrawalId, parsed.data.reason, email)
  if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
  await writeAudit(db, 'tron_payout_block_address', 'tron_blocked_addresses', null, {
    address: result.data.address,
    withdrawal_id: withdrawalId,
    reason: parsed.data.reason?.trim() || null,
  })
  return NextResponse.json({ ok: true, address: result.data.address })
}
