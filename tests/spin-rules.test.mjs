import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  AGE_ELIGIBILITY_REASON,
  PRIZE_SEGMENTS,
  TRY_AGAIN_SEGMENTS,
  evaluateSpinAvailability,
  interpretSpinRpcResult,
  isSpinEventEnded,
  isSpinEventStarted,
  segmentIndexForSpin,
} from '../lib/spin/rules.ts'

const NOW = Date.parse('2027-01-01T12:00:00.000Z')
const past = '2026-12-31T12:00:00.000Z'
const future = '2027-01-02T12:00:00.000Z'

const liveEvent = (overrides = {}) => ({
  status: 'live',
  starts_at: past,
  ends_at: future,
  spins_per_user: 1,
  eligibility: 'all',
  cap_naira: 100000,
  awarded_naira: 0,
  ...overrides,
})

test('null or missing event end date means no expiry', () => {
  assert.equal(isSpinEventEnded(null, NOW), false)
  assert.equal(isSpinEventEnded(undefined, NOW), false)
  assert.equal(isSpinEventEnded('', NOW), true)
  assert.equal(isSpinEventEnded(past, NOW), true)
  assert.equal(isSpinEventEnded(future, NOW), false)
  assert.equal(isSpinEventEnded('not-a-date', NOW), true)
})

test('start time check fails closed for missing or invalid values', () => {
  assert.equal(isSpinEventStarted(null, NOW), false)
  assert.equal(isSpinEventStarted('not-a-date', NOW), false)
  assert.equal(isSpinEventStarted(past, NOW), true)
  assert.equal(isSpinEventStarted(future, NOW), false)
})

test('availability allows a live event with no end date when age is verified', () => {
  const result = evaluateSpinAvailability({ event: liveEvent({ ends_at: null }), spinsUsed: 0, qualified: true, ageVerified: true, nowMs: NOW })
  assert.deepEqual(result, { canSpin: true, reason: 'Ready to spin' })
})

test('availability blocks expired, ended, paused, capped, ineligible and already spun events', () => {
  const base = { spinsUsed: 0, qualified: true, ageVerified: true, nowMs: NOW }
  assert.equal(evaluateSpinAvailability({ ...base, event: liveEvent({ ends_at: past }) }).canSpin, false)
  assert.equal(evaluateSpinAvailability({ ...base, event: liveEvent({ ends_at: past }) }).reason, 'The event has ended')
  assert.equal(evaluateSpinAvailability({ ...base, event: liveEvent({ status: 'ended', is_active: false }) }).reason, 'The event has ended')
  assert.equal(evaluateSpinAvailability({ ...base, event: liveEvent({ status: 'scheduled' }) }).reason, 'Not active')
  assert.equal(evaluateSpinAvailability({ ...base, event: liveEvent({ awarded_naira: 100000 }) }).reason, 'Prize cap reached')
  assert.equal(evaluateSpinAvailability({ ...base, spinsUsed: 1, event: liveEvent() }).reason, 'Already spun')
  assert.equal(evaluateSpinAvailability({ ...base, qualified: false, event: liveEvent({ eligibility: 'qualified' }) }).reason, 'Not eligible: complete qualification')
})

test('availability fails closed until age eligibility is verified server-side', () => {
  const result = evaluateSpinAvailability({ event: liveEvent(), spinsUsed: 0, qualified: true, ageVerified: false, nowMs: NOW })
  assert.equal(result.canSpin, false)
  assert.equal(result.reason, AGE_ELIGIBILITY_REASON)
})

test('RPC error property is treated as a rejection, never as a losing spin', () => {
  for (const [message, status] of [
    ['Event not found', 404],
    ['Not eligible: complete qualification', 403],
    ['Your account cannot spin right now', 403],
    ['Already spun', 409],
    ['Prize cap reached', 409],
    ['The event has ended', 409],
  ]) {
    const parsed = interpretSpinRpcResult({ error: message })
    assert.equal(parsed.ok, false)
    assert.equal(parsed.kind, 'rejected')
    assert.equal(parsed.status, status)
    assert.equal(parsed.message, message)
  }
  const wrapped = interpretSpinRpcResult([{ error: 'Already spun' }])
  assert.equal(wrapped.ok, false)
  assert.equal(wrapped.kind, 'rejected')
})

test('successful RPC payloads map to authoritative win or try-again outcomes', () => {
  assert.deepEqual(
    { ...interpretSpinRpcResult({ outcome: 'win', amount_naira: 5000, spin_index: 1, winner_number: 2 }), kind: undefined },
    { ok: true, outcome: 'win', amountNaira: 5000, recordedOutcome: 'win', spinIndex: 1, winnerNumber: 2, kind: undefined },
  )
  const losing = interpretSpinRpcResult({ outcome: 'try-again', amount_naira: 0 })
  assert.equal(losing.ok, true)
  assert.equal(losing.outcome, 'try-again')
  assert.equal(losing.amountNaira, 0)
  const arrayWrapped = interpretSpinRpcResult([{ outcome: 'win', awarded_naira: '2500' }])
  assert.equal(arrayWrapped.ok, true)
  assert.equal(arrayWrapped.amountNaira, 2500)
})

test('inconsistent RPC payloads are errors rather than wins or losses', () => {
  assert.equal(interpretSpinRpcResult(null).kind, 'error')
  assert.equal(interpretSpinRpcResult({ outcome: 'win', amount_naira: 0 }).kind, 'error')
  assert.equal(interpretSpinRpcResult({ outcome: 'win' }).kind, 'error')
  assert.equal(interpretSpinRpcResult({ outcome: 'mystery', amount_naira: 0 }).kind, 'error')
  assert.equal(interpretSpinRpcResult({ outcome: 'try-again', amount_naira: 'abc' }).kind, 'error')
})

test('segment mapping always matches the recorded outcome', () => {
  const fixedPrizes = [1000, 5000, 10000]
  assert.equal(segmentIndexForSpin({ outcome: 'win', amountNaira: 1000, fixedPrizes }), PRIZE_SEGMENTS[0])
  assert.equal(segmentIndexForSpin({ outcome: 'win', amountNaira: 5000, fixedPrizes }), PRIZE_SEGMENTS[1])
  assert.equal(segmentIndexForSpin({ outcome: 'win', amountNaira: 10000, fixedPrizes }), PRIZE_SEGMENTS[2])
  const randomPrize = segmentIndexForSpin({ outcome: 'win', amountNaira: 2340, fixedPrizes })
  assert.ok(PRIZE_SEGMENTS.includes(randomPrize))
  for (const spinIndex of [0, 1, 2, 7, 12]) {
    assert.ok(TRY_AGAIN_SEGMENTS.includes(segmentIndexForSpin({ outcome: 'try-again', amountNaira: 0, spinIndex })))
  }
  assert.equal(segmentIndexForSpin({ outcome: 'try-again', amountNaira: 0, random: () => 0 }), TRY_AGAIN_SEGMENTS[0])
})

test('spin route only selects confirmed spin_results columns and trusts only the session user id', async () => {
  const source = await readFile(new URL('../app/api/spin/route.ts', import.meta.url), 'utf8')
  assert.ok(!source.includes('segment_index'), 'segment_index is not a spin_results column')
  assert.ok(source.includes('spin_index'))
  assert.ok(source.includes('z.object({ event_id: z.string().uuid() }).strict()'))
  assert.ok(source.includes("db.rpc('spin_user', { p_event_id: eventId, p_user_id: user.id })"))
  assert.ok(!source.includes('new Date(event.ends_at)'))
  assert.ok(source.includes('interpretSpinRpcResult'))
})
