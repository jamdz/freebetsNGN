import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { queueNotification } from '@/lib/notifications'
import {
  AGE_ELIGIBILITY_REASON,
  evaluateSpinAvailability,
  interpretSpinRpcResult,
  isAgeEligibleForMonetaryPrize,
  segmentIndexForSpin,
} from '@/lib/spin/rules'

const bodySchema = z.object({ event_id: z.string().uuid() }).strict()
const mask = (value: string | null) => value ? `${value.slice(0, 3)}***` : '***'

const HISTORY_COLUMNS = 'id,event_id,outcome,amount_naira,spin_index,winner_number,created_at'
const WINNER_COLUMNS = 'id,amount_naira,created_at,user:profiles!spin_results_user_id_fkey(nickname)'
const EVENT_COLUMNS = 'id,name,status,starts_at,ends_at,spins_per_user,eligibility,is_active,cap_naira,awarded_naira'

export async function GET() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = createAdminClient()
  const { data: event, error } = await db
    .from('spin_events')
    .select(EVENT_COLUMNS)
    .eq('is_active', true)
    .in('status', ['scheduled', 'live'])
    .order('starts_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!event) return NextResponse.json({ event: null, recent_winners: [], history: [], can_spin: false, reason: 'Not active' })

  const [userSpins, winners, qualification] = await Promise.all([
    db.from('spin_results').select(HISTORY_COLUMNS, { count: 'exact' }).eq('event_id', event.id).eq('user_id', user.id).order('created_at', { ascending: false }),
    db.from('spin_results').select(WINNER_COLUMNS).eq('event_id', event.id).eq('outcome', 'win').order('created_at', { ascending: false }).limit(10),
    event.eligibility === 'qualified'
      ? db.rpc('is_user_qualified', { p_user_id: user.id })
      : Promise.resolve({ data: true, error: null }),
  ])
  if (userSpins.error) return NextResponse.json({ error: userSpins.error.message }, { status: 500 })
  if (winners.error) return NextResponse.json({ error: winners.error.message }, { status: 500 })
  if (qualification.error) return NextResponse.json({ error: qualification.error.message }, { status: 500 })

  const ageVerified = isAgeEligibleForMonetaryPrize()
  const { canSpin, reason } = evaluateSpinAvailability({
    event,
    spinsUsed: userSpins.count ?? 0,
    qualified: Boolean(qualification.data),
    ageVerified,
  })

  return NextResponse.json({
    event: {
      id: event.id,
      name: event.name,
      status: event.status,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      spins_per_user: event.spins_per_user,
      eligibility: event.eligibility,
      spins_used: userSpins.count ?? 0,
    },
    can_spin: canSpin,
    age_verified: ageVerified,
    reason,
    recent_winners: (winners.data ?? []).map((row: any) => ({
      nickname: mask(row.user?.nickname ?? row.user?.[0]?.nickname ?? null),
      amount_naira: row.amount_naira,
      created_at: row.created_at,
    })),
    history: userSpins.data ?? [],
  })
}

export async function POST(request: Request) {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const parsed = bodySchema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'event_id is required' }, { status: 400 })
  const eventId = parsed.data.event_id

  if (!isAgeEligibleForMonetaryPrize()) {
    return NextResponse.json({ error: AGE_ELIGIBILITY_REASON, code: 'age_verification_required' }, { status: 403 })
  }

  const db = createAdminClient()
  const { data, error } = await db.rpc('spin_user', { p_event_id: eventId, p_user_id: user.id })
  if (error) {
    console.error('[spin] spin_user rpc failed', { eventId, userId: user.id, message: error.message })
    return NextResponse.json({ error: 'Unable to spin', code: 'spin_failed' }, { status: 500 })
  }

  const result = interpretSpinRpcResult(data)
  if (!result.ok) {
    if (result.kind === 'rejected') {
      console.info('[spin] spin rejected', { eventId, userId: user.id, message: result.message })
      return NextResponse.json({ error: result.message, code: 'spin_rejected' }, { status: result.status })
    }
    console.error('[spin] invalid spin_user result', { eventId, userId: user.id, reason: result.message })
    return NextResponse.json(
      { error: 'The spin result could not be confirmed. Refresh to check your spin history.', code: 'spin_result_invalid' },
      { status: 502 },
    )
  }

  const { data: event } = await db.from('spin_events').select('fixed_prizes').eq('id', eventId).maybeSingle()
  const segmentIndex = segmentIndexForSpin({
    outcome: result.outcome,
    amountNaira: result.amountNaira,
    fixedPrizes: event?.fixed_prizes ?? null,
    spinIndex: result.spinIndex,
  })

  if (result.outcome === 'win') {
    try {
      await queueNotification('spin_win', user.id, { event_id: eventId, amount_naira: result.amountNaira })
    } catch (notificationError) {
      console.error('[spin] notification failed after recorded win', { eventId, userId: user.id, error: notificationError })
    }
  }

  return NextResponse.json({
    outcome: result.outcome,
    amountNaira: result.outcome === 'win' ? result.amountNaira : undefined,
    segmentIndex,
    spinIndex: result.spinIndex,
  })
}
