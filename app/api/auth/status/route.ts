import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { parseWalletSummary } from '@/lib/wallet'

function toNumberOrNull(value: unknown) {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export async function GET(request: Request) {
  const bearer = request.headers.get('authorization')?.match(/^Bearer\s+(.+)$/i)?.[1]
  const supabase = await createClient()
  const { data: { user } } = bearer ? await createAdminClient().auth.getUser(bearer) : await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const admin = createAdminClient()
  const [profileResult, walletResult, configResult] = await Promise.all([
    admin.from('profiles').select('id,nickname,email,phone,email_verified,phone_verified,status,deactivated_at,streak_count,last_visit_date,boosters_bonus').eq('id', user.id).maybeSingle(),
    admin.rpc('wallet_summary', { p_user_id: user.id }),
    admin.from('app_config').select('streak_days,boosters').eq('id', true).maybeSingle(),
  ])
  const profile = profileResult.data
  if (!profile) return NextResponse.json({ error: 'Profile unavailable' }, { status: 403 })
  if (profile.status === 'banned' || profile.status === 'suspended') return NextResponse.json({ error: 'This account is unavailable.' }, { status: 403 })
  if (profile.status === 'deactivated') {
    const deactivatedAt = profile.deactivated_at ? new Date(profile.deactivated_at).getTime() : 0
    if (!deactivatedAt || Date.now() - deactivatedAt > 30 * 24 * 60 * 60 * 1000) return NextResponse.json({ error: 'This account cannot be restored.' }, { status: 403 })
    await admin.from('profiles').update({ status: 'active', deactivated_at: null }).eq('id', user.id)
    profile.status = 'active'
  }
  if (walletResult.error) console.error('[auth/status] wallet summary unavailable:', walletResult.error.message)
  if (configResult.error) console.error('[auth/status] settings unavailable:', configResult.error.message)
  const wallet = walletResult.error ? null : parseWalletSummary(walletResult.data)
  const boosters = (configResult.data?.boosters ?? {}) as Record<string, unknown>
  return NextResponse.json({
    user: {
      ...profile,
      id: user.id,
      email: user.email,
      reward_balance_naira: wallet?.available ?? null,
      streak_days: toNumberOrNull(configResult.data?.streak_days),
      boosters_per_week: toNumberOrNull(boosters.perWeek),
      bonus_per_streak: toNumberOrNull(boosters.bonusPerStreak),
    },
  })
}
