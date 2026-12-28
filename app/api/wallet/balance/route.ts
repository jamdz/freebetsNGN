import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { parseWalletSummary } from '@/lib/wallet'

const noStore = { 'Cache-Control': 'private, no-store' }

export async function GET() {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data, error } = await createAdminClient().rpc('wallet_summary', { p_user_id: user.id })
  const summary = error ? null : parseWalletSummary(data)
  if (!summary) {
    if (error) console.error('[wallet/balance] wallet summary unavailable:', error.message)
    return NextResponse.json({ error: 'Unable to load wallet balance' }, { status: 503, headers: noStore })
  }
  return NextResponse.json({ available: summary.available, available_promo: summary.availablePromo, pending: summary.pending }, { headers: noStore })
}
