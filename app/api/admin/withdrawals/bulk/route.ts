import { NextResponse } from 'next/server'
import { requireAdminApi, verifyAdminPasswordForRequest } from '@/lib/admin-api'
import { adminUpdateWithdrawalParams } from '@/lib/tron/withdrawal-rpc'

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const body = await request.json().catch(() => null)
  if (!Array.isArray(body?.ids) || body.ids.length > 50 || body.action !== 'approve') return NextResponse.json({ error: 'Up to 50 ids and approve are required.' }, { status: 400 })
  if (!(await verifyAdminPasswordForRequest(body.admin_password))) return NextResponse.json({ error: 'Valid admin password required' }, { status: 403 })

  const db = auth.supabase
  const ids = body.ids as string[]
  // TRX payouts waiting for manual review must be confirmed one by one in TRX payouts.
  const { data: tronWithdrawals } = await db.from('withdrawals').select('id').in('id', ids).eq('method', 'tron')
  const tronIds = (tronWithdrawals ?? []).map((row) => row.id as string)
  const blocked = new Set<string>()
  if (tronIds.length) {
    const { data: items } = await db.from('tron_payout_items').select('withdrawal_id,status').in('withdrawal_id', tronIds)
    const itemsByWithdrawal = new Map((items ?? []).map((item) => [item.withdrawal_id as string, item.status as string]))
    for (const id of tronIds) {
      const status = itemsByWithdrawal.get(id)
      if (status !== 'awaiting_approval' && status !== 'approved') blocked.add(id)
    }
  }

  const results = []
  for (const id of ids) {
    if (blocked.has(id)) {
      results.push({ id, ok: false, error: 'TRX payout needs manual review or is not awaiting approval. Use TRX payouts.' })
      continue
    }
    const result = await db.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({ withdrawalId: id, action: 'approve', admin: process.env.ADMIN_EMAIL }))
    const payload = (Array.isArray(result.data) ? result.data[0] : result.data) as { error?: string } | null
    const ok = !result.error && !payload?.error
    if (ok && tronIds.includes(id)) {
      await db.from('tron_payout_items').update({ status: 'approved', updated_at: new Date().toISOString() }).eq('withdrawal_id', id).eq('status', 'awaiting_approval')
    }
    results.push({ id, ok, error: result.error?.message ?? payload?.error })
  }
  return NextResponse.json({ results })
}
