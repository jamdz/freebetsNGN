import { NextResponse } from 'next/server'
import { z } from 'zod'
import { requireAdminApi, verifyAdminPasswordForRequest, writeAudit } from '@/lib/admin-api'
import { normalizeTronAddress } from '@/lib/tron/address'

const schema = z.object({
  admin_password: z.string().min(1),
  action: z.enum(['add', 'remove']),
  address: z.string().min(1).max(64),
  reason: z.string().max(200).optional(),
}).strict()

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Invalid blocklist request.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(parsed.data.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const address = normalizeTronAddress(parsed.data.address)
  if (!address) return NextResponse.json({ error: 'Enter a valid TRON (TRX) wallet address.' }, { status: 400 })

  if (parsed.data.action === 'add') {
    const { error } = await auth.supabase.from('tron_blocked_addresses').upsert({
      address,
      reason: parsed.data.reason?.trim() ? parsed.data.reason.trim() : null,
      created_by: process.env.ADMIN_EMAIL ?? 'admin',
    }, { onConflict: 'address' })
    if (error) return NextResponse.json({ error: 'Unable to block this address. Is the TRON migration applied?' }, { status: 500 })
  } else {
    const { error } = await auth.supabase.from('tron_blocked_addresses').delete().eq('address', address)
    if (error) return NextResponse.json({ error: 'Unable to remove this address.' }, { status: 500 })
  }

  await writeAudit(auth.supabase, `tron_blocklist_${parsed.data.action}`, 'tron_blocked_addresses', null, { address })
  const { data: blocked } = await auth.supabase.from('tron_blocked_addresses').select('address,reason,created_at').order('created_at', { ascending: false }).limit(100)
  return NextResponse.json({ blocked: (blocked ?? []).map((row) => ({ address: row.address as string, reason: (row.reason as string | null) ?? null, created_at: row.created_at as string })) })
}
