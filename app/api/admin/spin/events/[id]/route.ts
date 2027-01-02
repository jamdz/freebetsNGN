import { z } from 'zod'
import { requireAdminApi, serverError, writeAudit } from '@/lib/admin-api'
import { computeOutstandingToSettle, computeWorstCasePayout, evaluateEventActivation, nicknameFromEmbed, spinLedgerReference } from '@/lib/spin/admin-rules'

const eventIdSchema = z.string().uuid()
const EVENT_COLUMNS = 'id,name,status,is_active,starts_at,ends_at,spins_per_user,eligibility,winners_target,fixed_prizes,random_min,random_max,win_chance,cap_naira,awarded_naira,notify_email'
const DUPLICATE_COLUMNS = 'name,starts_at,ends_at,spins_per_user,eligibility,winners_target,fixed_prizes,random_min,random_max,win_chance,cap_naira,notify_email'
const RESULT_COLUMNS = 'id,amount_naira,outcome,created_at,user:profiles!spin_results_user_id_fkey(nickname)'

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const id = (await params).id
  if (!eventIdSchema.safeParse(id).success) return Response.json({ error: 'Invalid event id' }, { status: 400 })

  const [event, results] = await Promise.all([
    auth.supabase.from('spin_events').select(EVENT_COLUMNS).eq('id', id).maybeSingle(),
    auth.supabase.from('spin_results').select(RESULT_COLUMNS).eq('event_id', id).order('created_at', { ascending: false }),
  ])
  if (event.error) return serverError()
  if (!event.data) return Response.json({ error: 'Event not found' }, { status: 404 })
  if (results.error) return serverError()

  const rows = results.data ?? []
  const winners = rows.filter((row: any) => row.outcome === 'win')
  const awarded = Number(event.data.awarded_naira ?? 0)

  // Outstanding is the real unsettled amount for this event's results: pending `spin` wallet_ledger
  // credits plus winning results that have no ledger row at all (spin_user credits as `available`).
  let ledgerRows: unknown[] = []
  if (rows.length > 0) {
    const ledgerResult = await auth.supabase
      .from('wallet_ledger')
      .select('amount_naira,status,source_reference')
      .eq('type', 'spin')
      .in('source_reference', rows.map((row: any) => spinLedgerReference(row.id)))
    if (ledgerResult.error) return serverError()
    ledgerRows = ledgerResult.data ?? []
  }

  return Response.json({
    event: event.data,
    monitor: {
      spins_count: rows.length,
      winners_count: winners.length,
      winners_target: event.data.winners_target,
      awarded_naira: awarded,
      cap_naira: event.data.cap_naira,
      worst_case_payout: computeWorstCasePayout({
        fixedPrizes: event.data.fixed_prizes,
        winnersTarget: event.data.winners_target,
        randomMax: event.data.random_max,
      }),
      outstanding_to_settle: computeOutstandingToSettle(rows, ledgerRows),
    },
    winners: winners.map((row: any) => ({
      id: row.id,
      amount_naira: row.amount_naira,
      created_at: row.created_at,
      nickname: nicknameFromEmbed(row.user),
    })),
  })
}

export async function PATCH(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const id = (await params).id
  if (!eventIdSchema.safeParse(id).success) return Response.json({ error: 'Invalid event id' }, { status: 400 })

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
    .select('id,status,is_active,starts_at,ends_at,winners_target,cap_naira,awarded_naira')
    .eq('id', id)
    .maybeSingle()
  if (readError) return serverError()
  if (!current) return Response.json({ error: 'Event not found' }, { status: 404 })

  let update: { is_active: boolean; status?: string }
  if (action === 'activate') {
    const { count, error: countError } = await auth.supabase
      .from('spin_results')
      .select('id', { count: 'exact', head: true })
      .eq('event_id', id)
      .eq('outcome', 'win')
    if (countError) return serverError()
    const activation = evaluateEventActivation({
      status: current.status,
      ends_at: current.ends_at,
      cap_naira: current.cap_naira,
      awarded_naira: current.awarded_naira,
      winners_target: current.winners_target,
      winners_count: count ?? 0,
    })
    if (!activation.allowed) return Response.json({ error: activation.error }, { status: 409 })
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
