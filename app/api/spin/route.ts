import { NextResponse } from 'next/server'
import { z } from 'zod'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { queueNotification } from '@/lib/notifications'
import {
  AGE_ELIGIBILITY_REASON,
  isAgeEligibleForMonetaryPrize,
  parseSpinRpcResult,
  resolveSpinPageState,
  segmentIndexForSpin,
} from '@/lib/spin'
import { approximateIp, buildSpinDeviceFingerprint, deviceHashFromSignals } from '@/lib/spin/admin-rules'

const bodySchema = z.object({ event_id: z.string().uuid() }).strict()
const mask = (value: string | null) => value ? `${value.slice(0, 3)}***` : '***'

const HISTORY_COLUMNS = 'id,event_id,outcome,amount_naira,spin_index,winner_number,created_at'
const WINNER_COLUMNS = 'id,amount_naira,created_at,user:profiles!spin_results_user_id_fkey(nickname)'
const EVENT_COLUMNS = 'id,name,status,starts_at,ends_at,spins_per_user,eligibility,is_active,cap_naira,awarded_naira,fixed_prizes,random_min,random_max'
const RECENT_EVENT_WINDOW_MS = 14 * 24 * 60 * 60 * 1000

export async function GET() {
  const client = await createClient()
  const { data: { user } } = await client.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const db = createAdminClient()
  const { data: activeEvent, error } = await db
    .from('spin_events')
    .select(EVENT_COLUMNS)
    .eq('is_active', true)
    .in('status', ['scheduled', 'live'])
    .order('starts_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  let event = activeEvent
  if (!event) {
    const windowStart = new Date(Date.now() - RECENT_EVENT_WINDOW_MS).toISOString()
    const { data: recentEvent, error: recentError } = await db
      .from('spin_events')
      .select(EVENT_COLUMNS)
      .in('status', ['cap_reached', 'ended'])
      .gte('starts_at', windowStart)
      .order('starts_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (recentError) return NextResponse.json({ error: recentError.message }, { status: 500 })
    event = recentEvent
  }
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
  const pageState = resolveSpinPageState(event, {
    qualified: Boolean(qualification.data),
    spinsUsed: userSpins.count ?? 0,
    now: Date.now(),
  })
  // Prize spins stay gated on server-verified age eligibility, so never advertise a ready spin
  // while that gate is closed.
  const canSpin = pageState.canSpin && ageVerified
  const reason = pageState.canSpin && !ageVerified ? AGE_ELIGIBILITY_REASON : pageState.reason

  return NextResponse.json({
    event: {
      id: event.id,
      name: event.name,
      status: event.status,
      starts_at: event.starts_at,
      ends_at: event.ends_at,
      spins_per_user: event.spins_per_user,
      eligibility: event.eligibility,
      fixed_prizes: event.fixed_prizes,
      random_min: event.random_min,
      random_max: event.random_max,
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

  const deviceHash = deviceHashFromSignals({
    userAgent: request.headers.get('user-agent'),
    fingerprint: request.headers.get('x-device-fingerprint'),
  })
  const forwardedIp = request.headers.get('x-real-ip')?.trim() || request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim()
  const ip = approximateIp(forwardedIp)

  const db = createAdminClient()
  const { data, error } = await db.rpc('spin_user', { p_event_id: eventId, p_user_id: user.id })
  if (error) {
    console.error('[spin] spin_user rpc failed', { eventId, userId: user.id, message: error.message })
    return NextResponse.json({ error: 'Unable to spin' }, { status: 500 })
  }

  const result = parseSpinRpcResult(data)
  if (!result.ok) {
    if (result.status === 502) {
      console.error('[spin] invalid spin_user result', { eventId, userId: user.id, error: result.error })
    } else {
      console.info('[spin] spin rejected', { eventId, userId: user.id, message: result.error })
    }
    return NextResponse.json({ error: result.error }, { status: result.status })
  }

  try {
    const { data: spinRow, error: spinRowError } = await db
      .from('spin_results')
      .select('id')
      .eq('event_id', eventId)
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle()
    if (spinRowError || !spinRow?.id) {
      console.error('[spin] device signal skipped, spin result not found', { eventId, userId: user.id, message: spinRowError?.message })
    } else {
      const { error: deviceError } = await db.from('devices').upsert({
        user_id: user.id,
        fingerprint: buildSpinDeviceFingerprint({ spinId: spinRow.id, deviceHash, approximateIp: ip }),
        last_seen_at: new Date().toISOString(),
      }, { onConflict: 'user_id,fingerprint' })
      if (deviceError) console.error('[spin] device signal save failed', { eventId, userId: user.id, message: deviceError.message })
    }
  } catch (deviceSignalError) {
    console.error('[spin] device signal save threw', { eventId, userId: user.id, error: deviceSignalError })
  }

  const { data: event } = await db.from('spin_events').select('fixed_prizes').eq('id', eventId).maybeSingle()
  const segmentIndex = segmentIndexForSpin({
    outcome: result.outcome,
    amountNaira: result.amountNaira,
    fixedPrizes: event?.fixed_prizes ?? null,
  })

  if (result.outcome === 'win' && result.notifyEmail) {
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
    spinIndex: null,
  })
}
