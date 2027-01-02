import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { createFakeDb } from './helpers/fake-supabase.mjs'

const nextServerMock = `data:text/javascript,${encodeURIComponent(`
  export const NextResponse = { json: (body, init = {}) => Response.json(body, { status: init.status ?? 200, headers: init.headers }) }
`)}`
const serverMock = `data:text/javascript,${encodeURIComponent(`
  export const createClient = async () => ({ auth: { getUser: async () => ({ data: { user: globalThis.__spinTestUser } }) } })
`)}`
const adminMock = `data:text/javascript,${encodeURIComponent(`
  export const createAdminClient = () => globalThis.__spinTestDb
`)}`
const notificationsMock = `data:text/javascript,${encodeURIComponent(`
  export const queueNotification = async () => {}
`)}`
const spinMock = `data:text/javascript,${encodeURIComponent(`
  export const AGE_ELIGIBILITY_REASON = 'Age verification required'
  export const isAgeEligibleForMonetaryPrize = () => true
  export const parseSpinRpcResult = (data) => {
    if (!data || typeof data !== 'object') return { ok: false, error: 'Unable to spin', status: 502 }
    if (typeof data.error === 'string' && data.error) return { ok: false, error: data.error, status: 409 }
    return {
      ok: true,
      outcome: data.outcome === 'win' ? 'win' : 'try-again',
      amountNaira: Number(data.amount_naira ?? 0),
      winnerNumber: null,
      notifyEmail: data.notify_email === true,
    }
  }
  export const resolveSpinPageState = () => ({ canSpin: true, reason: '' })
  export const segmentIndexForSpin = () => 0
`)}`

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'next/server') return { url: nextServerMock, shortCircuit: true }
    if (specifier === '@/lib/supabase/server') return { url: serverMock, shortCircuit: true }
    if (specifier === '@/lib/supabase/admin') return { url: adminMock, shortCircuit: true }
    if (specifier === '@/lib/notifications') return { url: notificationsMock, shortCircuit: true }
    if (specifier === '@/lib/spin') return { url: spinMock, shortCircuit: true }
    if (specifier.startsWith('@/')) return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const route = await import('../app/api/spin/route.ts')
const { parseSpinDeviceFingerprint } = await import('../lib/spin/admin-rules.ts')

const EVENT_ID = '11111111-1111-4111-8111-111111111111'
const USER_ID = '66666666-6666-4666-8666-666666666666'
const SPIN_ID = '55555555-5555-4555-8555-555555555555'

function setupDb(rpcResult) {
  const db = createFakeDb({
    tables: { spin_results: [] },
    rpc: async (name, params, fake) => {
      assert.equal(name, 'spin_user')
      assert.deepEqual(params, { p_event_id: EVENT_ID, p_user_id: USER_ID })
      fake.rows('spin_results').push({
        id: SPIN_ID,
        event_id: params.p_event_id,
        user_id: params.p_user_id,
        spin_index: 1,
        outcome: 'win',
        amount_naira: 500,
        created_at: '2027-01-01T00:00:00.000Z',
      })
      return { data: rpcResult, error: null }
    },
  })
  globalThis.__spinTestDb = db
  globalThis.__spinTestUser = { id: USER_ID }
  return db
}

function spinRequest(headers = {}) {
  return route.POST(new Request('http://localhost/api/spin', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'user-agent': 'V0TestBrowser/1.0 (Linux)',
      'x-forwarded-for': '102.89.34.17',
      'x-device-fingerprint': 'client-device-abc',
      ...headers,
    },
    body: JSON.stringify({ event_id: EVENT_ID }),
  }))
}

test('successful public spin response shape is unchanged while the device signal is stored', async () => {
  const db = setupDb({ outcome: 'win', amount_naira: 500, winner_number: 1, notify_email: false })
  const response = await spinRequest()
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ['amountNaira', 'outcome', 'segmentIndex', 'spinIndex'])
  assert.deepEqual(body, { outcome: 'win', amountNaira: 500, segmentIndex: 0, spinIndex: null })

  assert.equal(db.calls.upserts.length, 1)
  assert.equal(db.calls.upserts[0].table, 'devices')
  const saved = db.calls.upserts[0].row
  assert.equal(saved.user_id, USER_ID)
  assert.match(saved.last_seen_at, /^\d{4}-\d{2}-\d{2}T/)
  const signal = parseSpinDeviceFingerprint(saved.fingerprint)
  assert.equal(signal.spinId, SPIN_ID)
  assert.equal(signal.approximateIp, '102.89.34.x')
  assert.match(signal.deviceHash, /^[0-9a-f]{12}$/)
})

test('try-again spin response still omits the amount and records the signal', async () => {
  const db = setupDb({ outcome: 'try_again', amount_naira: 0, winner_number: null, notify_email: true })
  const response = await spinRequest({ 'x-real-ip': '2001:db8:85a3::8a2e:370:7334', 'x-device-fingerprint': '' })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(Object.keys(body).sort(), ['outcome', 'segmentIndex', 'spinIndex'])
  assert.deepEqual(body, { outcome: 'try-again', segmentIndex: 0, spinIndex: null })

  assert.equal(db.calls.upserts.length, 1)
  const signal = parseSpinDeviceFingerprint(db.calls.upserts[0].row.fingerprint)
  assert.equal(signal.spinId, SPIN_ID)
  assert.equal(signal.approximateIp, '2001:db8:85a3::x')
  assert.match(signal.deviceHash, /^[0-9a-f]{12}$/)
})
