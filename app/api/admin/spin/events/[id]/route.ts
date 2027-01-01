import { requireAdminApi, serverError, writeAudit } from '@/lib/admin-api'
import { isSpinEventEnded } from '@/lib/spin/rules'

const EVENT_COLUMNS = 'id,name,status,is_active,starts_at,ends_at,spins_per_user,eligibility,winners_target,fixed_prizes,random_min,random_max,win_chance,cap_naira,awarded_naira,notify_email'
const DUPLICATE_COLUMNS = 'name,starts_at,ends_at,spins_per_user,eligibility,winners_target,fixed_prizes,random_min,random_max,win_chance,cap_naira,notify_email'

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const id = (await params).id
  const [event, results] = await Promise.all([
    auth.supabase.from('spin_events').select(EVENT_COLUMNS).eq('id', id).single(),
    auth.supabase.from('spin_results').select('id,amount_naira,outcome,created_at,user:profiles!spin_results_user_id_fkey(nickname)').eq('event_id', id).order('created_at', { ascending: false }),
  ])
  if (event.error || results.error) return serverError()
  const winners = (results.data ?? []).filter((row: any) => row.outcome === 'win')
  const awarded = Number(event.data.awarded_naira ?? 0)
  return Response.json({
    event: event.data,
    monitor: {
      spins_count: results.data?.length ?? 0,
      winners_count: winners.length,
      winners_target: event.data.winners_target,
      awarded_naira: awarded,
      cap_naira: event.data.cap_naira,
      worst_case_payout: event.data.fixed_prizes.reduce((total: number, prize: number) => total + prize, 0) + Math.max(0, event.data.winners_target - 3) * event.data.random_max,
      outstanding_to_settle: 0,
    },
    winners: winners.map((row: any) => ({ id: row.id, amount_naira: row.amount_naira, created_at: row.created_at, nickname: row.user?.nickname?.slice(0, 3) + '***' })),
  })
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const id = (await params).id
  const body = await request.json().catch(() => null)
  const action = body?.action
  if (action !== 'activate' && action !== 'pause' && action !== 'end' && action !== 'duplicate') {
    return Response.json({ error: 'Unsupported action' }, { status: 400 })
  }

  if (action === 'duplicate') {
    const current = await auth.supabase.from('spin_events').select(DUPLICATE_COLUMNS).eq('id', id).maybeSingle()
    if (current.error) return serverError()
    if (!current.data) return Response.json({ error: 'Event not found' }, { status: 404 })
    const copy = await auth.supabase
      .from('spin_events')
      .insert({ ...current.data, name: `${current.data.name} copy`, status: 'draft', is_active: false, awarded_naira: 0 })
      .select('id')
      .single()
    if (copy.error) return Response.json({ error: copy.error.message }, { status: 400 })
    await writeAudit(auth.supabase, 'duplicate_spin_event', 'spin_event', copy.data.id, { source: id })
    return Response.json({ id: copy.data.id })
  }

  const { data: current, error: readError } = await auth.supabase
    .from('spin_events')
    .select('id,status,is_active,starts_at,ends_at,cap_naira,awarded_naira')
    .eq('id', id)
    .maybeSingle()
  if (readError) return serverError()
  if (!current) return Response.json({ error: 'Event not found' }, { status: 404 })

  let update: { is_active: boolean; status?: string }
  if (action === 'activate') {
    if (current.status === 'ended') return Response.json({ error: 'Ended events cannot be reactivated' }, { status: 409 })
    if (isSpinEventEnded(current.ends_at)) return Response.json({ error: 'The event end date has already passed' }, { status: 409 })
    const cap = Number(current.cap_naira ?? NaN)
    if (Number.isFinite(cap) && cap > 0 && Number(current.awarded_naira ?? 0) >= cap) {
      return Response.json({ error: 'The prize cap has been reached' }, { status: 409 })
    }
    update = { is_active: true, status: current.status === 'live' ? 'live' : 'scheduled' }
  } else if (action === 'pause') {
    if (current.status === 'ended') return Response.json({ error: 'The event has already ended' }, { status: 409 })
    update = { is_active: false }
  } else {
    if (body?.confirmation !== 'END') return Response.json({ error: 'Type END to confirm' }, { status: 400 })
    update = { is_active: false, status: 'ended' }
  }

  const result = await auth.supabase.from('spin_events').update(update).eq('id', id).select('id,status,is_active').single()
  if (result.error) return Response.json({ error: result.error.message }, { status: 400 })

  let warning: string | undefined
  if (action === 'activate') {
    const tick = await auth.supabase.rpc('spin_tick')
    if (tick.error) {
      console.error('[admin] spin_tick failed after activating event', { id, message: tick.error.message })
      warning = `Event activated but the lifecycle tick failed: ${tick.error.message}`
    }
  }

  await writeAudit(auth.supabase, `spin_event_${action}`, 'spin_event', id, {})
  return Response.json({ event: result.data, ...(warning ? { warning } : {}) })
}
