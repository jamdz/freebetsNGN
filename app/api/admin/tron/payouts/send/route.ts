import { NextResponse } from 'next/server'
import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { sendTronPayout } from '@/lib/server/tron/payout'

export const runtime = 'nodejs'

const MAX_ITEMS = 100

const schema = z.object({
  itemIds: z.array(z.string().uuid()).min(1).max(MAX_ITEMS),
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
}).strict()

type ItemRow = { id: string; withdrawal_id: string; network: string }

function serializeResult(itemId: string, withdrawalId: string | null, result: Awaited<ReturnType<typeof sendTronPayout>>) {
  return result.ok
    ? {
        itemId,
        withdrawalId,
        ok: true,
        status: result.status,
        txid: result.txid ?? null,
        trxSun: result.trxSun ?? null,
        confirmed: result.confirmed ?? false,
        message: result.message ?? null,
      }
    : {
        itemId,
        withdrawalId,
        ok: false,
        code: result.code,
        error: result.error,
        txid: result.txid ?? null,
        trxSun: result.trxSun ?? null,
      }
}

/**
 * Manual "Send approved" action. Password + TOTP + stateful admin session, mainnet only in
 * Production. Items are processed sequentially; each result is returned per item. Responses
 * and audit rows carry only item ids, txids, amounts and error codes — never key material.
 */
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) {
    return NextResponse.json({ error: `Select between 1 and ${MAX_ITEMS} approved payouts to send.`, code: 'invalid_request' }, { status: 400 })
  }

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response
  const { db, email } = auth

  // Mainnet sends are refused outside Vercel Production; nile works everywhere.
  const network = resolveAdminTronNetwork()
  if (!network.ok) return network.response

  const settings = await loadTronSettings(db)
  if (!settings) {
    return NextResponse.json({ error: 'TRX payout settings are not available. Apply the wallet vault migration first.', code: 'config' }, { status: 409 })
  }
  if (settings.paused) {
    return NextResponse.json({ error: 'TRX payouts are paused. Turn off the kill switch in TRX Payouts before sending.', code: 'paused' }, { status: 409 })
  }

  const itemIds = [...new Set(parsed.data.itemIds)]
  const batchMax = Math.min(MAX_ITEMS, Math.max(1, Number(settings.batch_max_items) || 1))
  if (itemIds.length > batchMax) {
    return NextResponse.json({ error: `You can send at most ${batchMax} payouts in one batch.`, code: 'batch_too_large' }, { status: 400 })
  }

  const { data: rows, error } = await db.from('tron_payout_items').select('id,withdrawal_id,network').in('id', itemIds)
  if (error) return NextResponse.json({ error: 'Unable to load the selected payouts.' }, { status: 500 })
  const byId = new Map(((rows ?? []) as ItemRow[]).map((row) => [row.id, row]))

  const results: Array<Record<string, unknown>> = []
  let sent = 0
  let processing = 0
  let failed = 0

  for (const itemId of itemIds) {
    const row = byId.get(itemId)
    if (!row) {
      failed += 1
      results.push({ itemId, withdrawalId: null, ok: false, code: 'not_found', error: 'Payout item not found.' })
      continue
    }
    if (row.network !== network.network) {
      failed += 1
      results.push({
        itemId,
        withdrawalId: row.withdrawal_id,
        ok: false,
        code: 'network_mismatch',
        error: `This payout was requested for ${row.network}, but this deployment pays on ${network.network}.`,
      })
      continue
    }

    const result = await sendTronPayout(row.withdrawal_id, { actor: email, db, manual: true })
    results.push(serializeResult(itemId, row.withdrawal_id, result))
    if (result.ok) {
      if (result.status === 'sent') sent += 1
      else processing += 1
    } else {
      failed += 1
    }
    await writeAudit(db, 'tron_payout_send', 'withdrawal', row.withdrawal_id, {
      item_id: itemId,
      ok: result.ok,
      status: result.ok ? result.status : null,
      code: result.ok ? null : result.code,
      txid: result.txid ?? null,
    })
  }

  const summary = { requested: itemIds.length, sent, processing, failed }
  await writeAudit(db, 'tron_payout_send_batch', 'tron_payout_items', null, summary)
  return NextResponse.json({ ok: true, results, summary })
}
