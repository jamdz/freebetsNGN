import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import {
  AGE_ELIGIBILITY_REASON,
  AGE_ELIGIBILITY_VERIFIED,
  PRIZE_SEGMENTS,
  TRY_AGAIN_SEGMENTS,
  isAgeEligibleForMonetaryPrize,
  isSpinEventEnded,
  isSpinEventStarted,
  segmentIndexForSpin,
} from '../lib/spin.ts'

const NOW = Date.parse('2027-01-01T12:00:00.000Z')
const past = '2026-12-31T12:00:00.000Z'
const future = '2027-01-02T12:00:00.000Z'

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

test('age eligibility remains fail-closed until server verification exists', () => {
  assert.equal(AGE_ELIGIBILITY_VERIFIED, false)
  assert.equal(isAgeEligibleForMonetaryPrize(), false)
  assert.match(AGE_ELIGIBILITY_REASON, /Age verification required/i)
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
  assert.ok(source.includes('parseSpinRpcResult'))
  assert.ok(!source.includes('interpretSpinRpcResult'))
  assert.ok(source.includes('resolveSpinPageState'))
  assert.ok(source.includes("in('status', ['cap_reached', 'ended'])"))
  assert.ok(source.includes('RECENT_EVENT_WINDOW_MS'))
  assert.ok(source.includes("result.outcome === 'win' && result.notifyEmail"))
  assert.ok(source.includes('isAgeEligibleForMonetaryPrize()'))
})

test('spin wheel history uses the shared outcome label', async () => {
  const source = await readFile(new URL('../components/freebet/spin-wheel.tsx', import.meta.url), 'utf8')
  assert.ok(source.includes('historyOutcomeLabel(row.outcome,row.amount_naira)'))
})
