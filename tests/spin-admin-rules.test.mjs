import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

const adminApiMock = `data:text/javascript,${encodeURIComponent(`
  export const requireAdminApi = async () => ({ supabase: globalThis.__spinAdminSupabase })
  export const serverError = (message = 'Admin action failed') => Response.json({ error: message }, { status: 500 })
  export const writeAudit = async () => {}
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === '@/lib/admin-api') return { url: adminApiMock, shortCircuit: true }
    if (specifier.startsWith('@/')) return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const route = await import('../app/api/admin/spin/events/[id]/route.ts')
const {
  MISSING_NICKNAME_LABEL,
  computeOutstandingToSettle,
  computeWorstCasePayout,
  evaluateEventActivation,
  maskNickname,
  nicknameFromEmbed,
  safeFixedPrizes,
  spinLedgerReference,
} = await import('../lib/spin/admin-rules.ts')
const { buildCreateSpinEventPayload, emptySpinEventForm } = await import('../lib/spin/create-event.ts')

const EVENT_ID = '11111111-1111-4111-8111-111111111111'

function chain(result) {
  const builder = {
    select: () => builder,
    eq: () => builder,
    in: () => builder,
    order: () => builder,
    limit: () => builder,
    maybeSingle: async () => result,
    single: async () => result,
    then: (resolve, reject) => Promise.resolve(result).then(resolve, reject),
    catch: (reject) => Promise.resolve(result).catch(reject),
    finally: (onFinally) => Promise.resolve(result).finally(onFinally),
  }
  return builder
}

function createFakeSupabase({ event = null, results = [], ledger = [], winnerCount = 0, tickError = null } = {}) {
  const calls = { updates: [], ticks: 0, ledgerFilters: null }
  return {
    calls,
    from(table) {
      if (table === 'spin_events') {
        return {
          select: () => chain({ data: event, error: null }),
          update: (values) => {
            calls.updates.push(values)
            return chain({ data: { id: event?.id ?? EVENT_ID, status: values.status ?? event?.status ?? null, is_active: values.is_active }, error: null })
          },
        }
      }
      if (table === 'spin_results') {
        return {
          select: (_columns, options) => chain(options?.head ? { data: null, count: winnerCount, error: null } : { data: results, error: null }),
        }
      }
      if (table === 'wallet_ledger') {
        return {
          select: () => {
            const builder = chain({ data: ledger, error: null })
            builder.eq = (column, value) => {
              calls.ledgerFilters = { ...calls.ledgerFilters, [column]: value }
              return builder
            }
            builder.in = (column, values) => {
              calls.ledgerFilters = { ...calls.ledgerFilters, [column]: values }
              return builder
            }
            return builder
          },
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
    async rpc(name) {
      if (name !== 'spin_tick') throw new Error(`unexpected rpc ${name}`)
      calls.ticks += 1
      return { data: null, error: tickError }
    },
  }
}

const baseEvent = (overrides = {}) => ({
  id: EVENT_ID,
  name: 'Lucky Spin',
  status: 'scheduled',
  is_active: false,
  starts_at: '2026-12-01T00:00:00.000Z',
  ends_at: '2099-01-01T00:00:00.000Z',
  spins_per_user: 1,
  eligibility: 'all',
  winners_target: 5,
  fixed_prizes: [1000, 5000, 10000],
  random_min: 10,
  random_max: 500,
  win_chance: 0.2,
  cap_naira: 100000,
  awarded_naira: 0,
  notify_email: false,
  ...overrides,
})

function withSupabase(supabase) {
  globalThis.__spinAdminSupabase = supabase
}

async function getEvent(id = EVENT_ID) {
  return route.GET(new Request(`http://localhost/api/admin/spin/events/${id}`), { params: Promise.resolve({ id }) })
}

async function patchEvent(action, body = {}) {
  return route.PATCH(
    new Request(`http://localhost/api/admin/spin/events/${EVENT_ID}`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    }),
    { params: Promise.resolve({ id: EVENT_ID }) },
  )
}

test('cap_reached event cannot be reactivated', async () => {
  const supabase = createFakeSupabase({ event: baseEvent({ status: 'cap_reached', is_active: false }) })
  withSupabase(supabase)
  const response = await patchEvent('activate')
  assert.equal(response.status, 409)
  const payload = await response.json()
  assert.match(payload.error, /prize cap/i)
  assert.equal(supabase.calls.updates.length, 0)
  assert.equal(supabase.calls.ticks, 0)
})

test('event whose winner target is already reached cannot be reactivated', async () => {
  const supabase = createFakeSupabase({ event: baseEvent({ winners_target: 5 }), winnerCount: 5 })
  withSupabase(supabase)
  const response = await patchEvent('activate')
  assert.equal(response.status, 409)
  const payload = await response.json()
  assert.match(payload.error, /winner target/i)
  assert.equal(supabase.calls.updates.length, 0)
})

test('expired event cannot be reactivated', async () => {
  const supabase = createFakeSupabase({ event: baseEvent({ ends_at: '2020-01-01T00:00:00.000Z' }) })
  withSupabase(supabase)
  const response = await patchEvent('activate')
  assert.equal(response.status, 409)
  const payload = await response.json()
  assert.match(payload.error, /end date/i)
  assert.equal(supabase.calls.updates.length, 0)
})

test('eligible scheduled event still activates and runs the lifecycle tick', async () => {
  const supabase = createFakeSupabase({ event: baseEvent({ winners_target: 5 }), winnerCount: 2 })
  withSupabase(supabase)
  const response = await patchEvent('activate')
  assert.equal(response.status, 200)
  assert.deepEqual(supabase.calls.updates, [{ is_active: true, status: 'scheduled' }])
  assert.equal(supabase.calls.ticks, 1)
})

test('missing admin event returns 404 instead of 500', async () => {
  withSupabase(createFakeSupabase({ event: null }))
  const response = await getEvent()
  assert.equal(response.status, 404)
  assert.deepEqual(await response.json(), { error: 'Event not found' })
})

test('admin event route rejects malformed ids', async () => {
  withSupabase(createFakeSupabase({ event: null }))
  const response = await getEvent('not-a-uuid')
  assert.equal(response.status, 400)
})

test('missing or null profile nicknames fall back to a safe label', async () => {
  const results = [
    { id: 'r1', amount_naira: 5000, outcome: 'win', created_at: '2027-01-01T00:00:00.000Z', user: null },
    { id: 'r2', amount_naira: 1000, outcome: 'win', created_at: '2027-01-01T00:01:00.000Z', user: { nickname: null } },
    { id: 'r3', amount_naira: 10000, outcome: 'win', created_at: '2027-01-01T00:02:00.000Z', user: [{ nickname: 'Adaeze' }] },
  ]
  withSupabase(createFakeSupabase({ event: baseEvent(), results }))
  const response = await getEvent()
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.deepEqual(payload.winners.map((winner) => winner.nickname), [MISSING_NICKNAME_LABEL, MISSING_NICKNAME_LABEL, 'Ada***'])
  assert.ok(payload.winners.every((winner) => !String(winner.nickname).includes('undefined')))
})

test('malformed fixed_prizes does not crash the monitor calculation', async () => {
  withSupabase(createFakeSupabase({ event: baseEvent({ fixed_prizes: 'not-an-array', winners_target: 5, random_max: 500 }) }))
  const broken = await getEvent()
  assert.equal(broken.status, 200)
  assert.equal((await broken.json()).monitor.worst_case_payout, 1000)

  withSupabase(createFakeSupabase({ event: baseEvent({ fixed_prizes: [null, 'oops', 5000], winners_target: 5, random_max: 500 }) }))
  const partial = await getEvent()
  assert.equal(partial.status, 200)
  assert.equal((await partial.json()).monitor.worst_case_payout, 6000)
})

test('ended event cannot be reactivated', async () => {
  const supabase = createFakeSupabase({ event: baseEvent({ status: 'ended', is_active: false }) })
  withSupabase(supabase)
  const response = await patchEvent('activate')
  assert.equal(response.status, 409)
  const payload = await response.json()
  assert.match(payload.error, /ended/i)
  assert.equal(supabase.calls.updates.length, 0)
  assert.equal(supabase.calls.ticks, 0)
})

test('outstanding_to_settle is 0 when every winning spin has an available ledger credit', async () => {
  const results = [
    { id: 'r1', amount_naira: 5000, outcome: 'win', created_at: '2027-01-01T00:00:00.000Z', user: { nickname: 'Ada' } },
    { id: 'r2', amount_naira: 0, outcome: 'try_again', created_at: '2027-01-01T00:01:00.000Z', user: { nickname: 'Bola' } },
  ]
  const ledger = [{ amount_naira: 5000, status: 'available', source_reference: 'spin:r1' }]
  const supabase = createFakeSupabase({ event: baseEvent(), results, ledger })
  withSupabase(supabase)
  const response = await getEvent()
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.monitor.outstanding_to_settle, 0)
  assert.equal(supabase.calls.ledgerFilters.type, 'spin')
  assert.deepEqual(supabase.calls.ledgerFilters.source_reference, ['spin:r1', 'spin:r2'])
})

test('outstanding_to_settle sums pending spin credits and winning results without a ledger row', async () => {
  const results = [
    { id: 'r1', amount_naira: 5000, outcome: 'win', created_at: '2027-01-01T00:00:00.000Z', user: { nickname: 'Ada' } },
    { id: 'r2', amount_naira: 1000, outcome: 'win', created_at: '2027-01-01T00:01:00.000Z', user: { nickname: 'Bola' } },
    { id: 'r3', amount_naira: 2500, outcome: 'win', created_at: '2027-01-01T00:02:00.000Z', user: { nickname: 'Chidi' } },
    { id: 'r4', amount_naira: 0, outcome: 'try_again', created_at: '2027-01-01T00:03:00.000Z', user: { nickname: 'Dara' } },
  ]
  const ledger = [
    { amount_naira: 5000, status: 'available', source_reference: 'spin:r1' },
    { amount_naira: 1000, status: 'pending', source_reference: 'spin:r2' },
  ]
  withSupabase(createFakeSupabase({ event: baseEvent(), results, ledger }))
  const response = await getEvent()
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.monitor.outstanding_to_settle, 3500)
  assert.equal(payload.monitor.winners_count, 3)
})

test('create event payload matches the POST schema exactly', () => {
  const result = buildCreateSpinEventPayload({
    name: '  Easter Spin  ',
    starts_at: '2027-04-01T10:00',
    ends_at: '2027-04-02T10:00',
    spins_per_user: '2',
    eligibility: 'all',
    winners_target: '5',
    fixed_prizes: ['1000', '5000', '10000'],
    random_min: '100',
    random_max: '1000',
    win_chance: '0.02',
    cap_naira: '50000',
    notify_email: false,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(result.payload, {
    name: 'Easter Spin',
    starts_at: '2027-04-01T09:00:00.000Z',
    ends_at: '2027-04-02T09:00:00.000Z',
    spins_per_user: 2,
    eligibility: 'all',
    winners_target: 5,
    fixed_prizes: [1000, 5000, 10000],
    random_min: 100,
    random_max: 1000,
    win_chance: 0.02,
    cap_naira: 50000,
    notify_email: false,
  })

  const withoutEnd = buildCreateSpinEventPayload({
    ...emptySpinEventForm(),
    name: 'No end date',
    starts_at: '2027-04-01T10:00',
    fixed_prizes: ['100', '200', '300'],
    cap_naira: '5000',
  })
  assert.equal(withoutEnd.ok, true)
  assert.equal('ends_at' in withoutEnd.payload, false)
})

test('create event validation enforces range, multiples of 10, and end after start', () => {
  const base = {
    ...emptySpinEventForm(),
    name: 'Lucky Spin',
    starts_at: '2027-04-01T10:00',
    fixed_prizes: ['1000', '2000', '3000'],
    cap_naira: '20000',
  }

  const badRange = buildCreateSpinEventPayload({ ...base, random_min: '2000', random_max: '1000' })
  assert.equal(badRange.ok, false)
  assert.ok(badRange.errors.some((error) => /must not exceed/.test(error)))

  const badStep = buildCreateSpinEventPayload({ ...base, random_min: '105' })
  assert.equal(badStep.ok, false)
  assert.ok(badStep.errors.some((error) => /multiple of 10/.test(error)))

  const badEnd = buildCreateSpinEventPayload({ ...base, ends_at: '2027-04-01T09:59' })
  assert.equal(badEnd.ok, false)
  assert.ok(badEnd.errors.some((error) => /after start time/.test(error)))

  const missing = buildCreateSpinEventPayload(emptySpinEventForm())
  assert.equal(missing.ok, false)
  assert.ok(missing.errors.length > 0)
})

test('computeOutstandingToSettle tolerates malformed input', () => {
  assert.equal(computeOutstandingToSettle(null, null), 0)
  assert.equal(spinLedgerReference('r1'), 'spin:r1')
  assert.equal(
    computeOutstandingToSettle(
      [{ id: 'r1', outcome: 'win', amount_naira: '250.5' }, { id: 'r2', outcome: 'try_again', amount_naira: 100 }],
      [{ status: 'pending', source_reference: 'spin:r9', amount_naira: 99.5 }],
    ),
    350,
  )
})

test('admin rule helpers handle edge cases directly', () => {
  assert.equal(maskNickname(undefined), MISSING_NICKNAME_LABEL)
  assert.equal(maskNickname('   '), MISSING_NICKNAME_LABEL)
  assert.equal(maskNickname('Tunde'), 'Tun***')
  assert.equal(nicknameFromEmbed([{ nickname: 'Bola' }]), 'Bol***')
  assert.deepEqual(safeFixedPrizes(null), [])
  assert.deepEqual(safeFixedPrizes([100, 'x', -5, Infinity]), [100])
  assert.equal(computeWorstCasePayout({ fixedPrizes: null, winnersTarget: null, randomMax: 'x' }), 0)
  assert.deepEqual(evaluateEventActivation({ status: 'ended', ends_at: null, cap_naira: null, awarded_naira: null, winners_target: 3, winners_count: 0 }), { allowed: false, error: 'Ended events cannot be reactivated' })
  assert.deepEqual(evaluateEventActivation({ status: 'scheduled', ends_at: null, cap_naira: 1000, awarded_naira: 1000, winners_target: 3, winners_count: 0 }), { allowed: false, error: 'The prize cap has been reached' })
  assert.deepEqual(evaluateEventActivation({ status: 'scheduled', ends_at: null, cap_naira: 1000, awarded_naira: 0, winners_target: 3, winners_count: 0 }), { allowed: true })
})
