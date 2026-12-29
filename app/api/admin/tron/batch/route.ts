import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { processTronBatch } from '@/lib/server/tron/payout'

const schema = z.object({ admin_password: z.string().min(1) }).strict()

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Admin password required.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const summary = await processTronBatch({ actor: process.env.ADMIN_EMAIL ?? 'admin', db: auth.supabase })
  await writeAudit(auth.supabase, 'tron_payout_batch', 'tron_payout_items', null, { attempted: summary.attempted, sent: summary.sent, processing: summary.processing, failed: summary.failed })
  return NextResponse.json({ summary })
}
