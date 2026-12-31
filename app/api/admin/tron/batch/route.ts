import { NextResponse } from 'next/server'
import { z } from 'zod'
import { writeAudit } from '@/lib/admin-api'
import { requireTronAdminWrite, resolveAdminTronNetwork } from '@/lib/admin-tron'
import { processTronBatch } from '@/lib/server/tron/payout'

export const runtime = 'nodejs'

const schema = z.object({
  admin_password: z.string().min(1).max(200),
  totp_code: z.string().min(6).max(8),
}).strict()

// Runs the batch send/reconcile loop once. Same guard as every other on-chain TRX action:
// password + TOTP + stateful session, mainnet only in Production.
export async function POST(request: Request) {
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Admin password and authenticator code required.' }, { status: 400 })

  const auth = await requireTronAdminWrite(parsed.data)
  if ('response' in auth) return auth.response

  const network = resolveAdminTronNetwork()
  if (!network.ok) return network.response

  const summary = await processTronBatch({ actor: auth.email, db: auth.db })
  await writeAudit(auth.db, 'tron_payout_batch', 'tron_payout_items', null, {
    attempted: summary.attempted,
    sent: summary.sent,
    processing: summary.processing,
    failed: summary.failed,
  })
  return NextResponse.json({ summary })
}
