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
  FRAUD_RECENT_LIMIT,
  MISSING_NICKNAME_LABEL,
  approximateIp,
  buildFraudRows,
  buildSpinDeviceFingerprint,
  computeWorstCasePayout,
  deviceHashFromSignals,
  evaluateEventActivation,
  maskNickname,
  nicknameFromEmbed,
  parseSpinDeviceFingerprint,
  safeFixedPrizes,
} = await import('../lib/spin/admin-rules.ts')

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

function createFakeSupabase({ event = null, results = [], devices = [], winnerCount = 0, tickError = null } = {}) {
  const calls = { updates: [], ticks: 0 }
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
      if (table === 'devices') {
        return {
          select: () => chain({ data: devices, error: null }),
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

test('fraud view is empty when an event has no spins or device data', async () => {
  withSupabase(createFakeSupabase({ event: baseEvent(), results: [], devices: [] }))
  const response = await getEvent()
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.deepEqual(payload.fraud, [])
})

test('fraud view returns recent spins with masked nicknames and device signals', async () => {
  const spinOne = '22222222-2222-4222-8222-222222222222'
  const spinTwo = '33333333-3333-4333-8333-333333333333'
  const spinThree = '44444444-4444-4444-8444-444444444444'
  const results = [
    { id: spinOne, user_id: 'u1', amount_naira: 5000, outcome: 'win', created_at: '2027-01-01T00:02:00.000Z', user: { nickname: 'Adaeze' } },
    { id: spinTwo, user_id: 'u2', amount_naira: 0, outcome: 'try_again', created_at: '2027-01-01T00:01:00.000Z', user: null },
    { id: spinThree, user_id: 'u3', amount_naira: 0, outcome: 'try_again', created_at: '2027-01-01T00:00:00.000Z', user: [{ nickname: 'Tunde' }] },
  ]
  const devices = [
    { user_id: 'u1', fingerprint: buildSpinDeviceFingerprint({ spinId: spinOne, deviceHash: 'abc123def456', approximateIp: '102.89.34.x' }) },
    { user_id: 'u2', fingerprint: buildSpinDeviceFingerprint({ spinId: spinTwo, deviceHash: null, approximateIp: '2001:db8::x' }) },
    { user_id: 'u4', fingerprint: buildSpinDeviceFingerprint({ spinId: '99999999-9999-4999-8999-999999999999', deviceHash: 'ffffffffffff', approximateIp: '10.0.0.x' }) },
  ]
  withSupabase(createFakeSupabase({ event: baseEvent(), results, devices }))
  const response = await getEvent()
  assert.equal(response.status, 200)
  const payload = await response.json()
  assert.equal(payload.fraud.length, 3)
  assert.deepEqual(payload.fraud[0], {
    id: spinOne,
    nickname: 'Ada***',
    outcome: 'win',
    amount_naira: 5000,
    ip: '102.89.34.x',
    device_hash: 'abc123def456',
    created_at: '2027-01-01T00:02:00.000Z',
  })
  assert.equal(payload.fraud[1].nickname, MISSING_NICKNAME_LABEL)
  assert.equal(payload.fraud[1].ip, '2001:db8::x')
  assert.equal(payload.fraud[1].device_hash, null)
  assert.equal(payload.fraud[2].nickname, 'Tun***')
  assert.equal(payload.fraud[2].ip, null)
  assert.equal(payload.fraud[2].device_hash, null)
})

test('fraud rows cap at the recent limit and tolerate malformed signals', () => {
  const spins = Array.from({ length: FRAUD_RECENT_LIMIT + 5 }, (_, index) => ({
    id: `spin-${index}`,
    outcome: 'try_again',
    amount_naira: '0',
    created_at: '2027-01-01T00:00:00.000Z',
    user: { nickname: 'Bola' },
  }))
  const rows = buildFraudRows(spins, [{ fingerprint: 'not-a-spin-signal' }, { fingerprint: null }])
  assert.equal(rows.length, FRAUD_RECENT_LIMIT)
  assert.equal(rows[0].nickname, 'Bol***')
  assert.equal(rows[0].ip, null)
  assert.equal(rows[0].device_hash, null)
})

test('device signal helpers mask IPs, hash device details, and round-trip fingerprints', () => {
  assert.equal(approximateIp('102.89.34.17'), '102.89.34.x')
  assert.equal(approximateIp('102.89.34.17, 10.0.0.1'), '102.89.34.x')
  assert.equal(approximateIp('999.1.1.1'), null)
  assert.equal(approximateIp('2001:0db8:85a3:0000:0000:8a2e:0370:7334'), '2001:0db8:85a3::x')
  assert.equal(approximateIp('::ffff:102.89.34.17'), '102.89.34.x')
  assert.equal(approximateIp('not-an-ip'), null)
  assert.equal(approximateIp(null), null)

  assert.equal(deviceHashFromSignals({ userAgent: '', fingerprint: '' }), null)
  const hashA = deviceHashFromSignals({ userAgent: 'TestBrowser/1.0', fingerprint: 'client-fp' })
  const hashB = deviceHashFromSignals({ userAgent: 'TestBrowser/1.0', fingerprint: 'client-fp' })
  assert.match(hashA, /^[0-9a-f]{12}$/)
  assert.equal(hashA, hashB)
  assert.notEqual(hashA, deviceHashFromSignals({ userAgent: 'OtherBrowser/2.0', fingerprint: 'client-fp' }))

  const fingerprint = buildSpinDeviceFingerprint({ spinId: 'spin-1', deviceHash: hashA, approximateIp: '102.89.34.x' })
  assert.deepEqual(parseSpinDeviceFingerprint(fingerprint), { spinId: 'spin-1', deviceHash: hashA, approximateIp: '102.89.34.x' })
  assert.deepEqual(parseSpinDeviceFingerprint(buildSpinDeviceFingerprint({ spinId: 'spin-2', deviceHash: null, approximateIp: null })), { spinId: 'spin-2', deviceHash: null, approximateIp: null })
  assert.deepEqual(parseSpinDeviceFingerprint('plain-fingerprint'), { spinId: null, deviceHash: null, approximateIp: null })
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
