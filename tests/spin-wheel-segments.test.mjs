import assert from 'node:assert/strict'
import test from 'node:test'
import { PRIZE_SEGMENTS, TRY_AGAIN_SEGMENTS, buildWheelSegments } from '../lib/spin.ts'

const event = (overrides = {}) => ({
  fixed_prizes: [1000, 5000, 10000],
  random_min: 100,
  random_max: 1000,
  ...overrides,
})

test('builds 8 segments from the live fixed prizes and random range', () => {
  const segments = buildWheelSegments(event())
  assert.equal(segments.length, 8)
  assert.deepEqual(segments[PRIZE_SEGMENTS[0]], { label: '₦1,000', amountNaira: 1000 })
  assert.deepEqual(segments[PRIZE_SEGMENTS[1]], { label: '₦5,000', amountNaira: 5000 })
  assert.deepEqual(segments[PRIZE_SEGMENTS[2]], { label: '₦10,000', amountNaira: 10000 })
  assert.deepEqual(segments[PRIZE_SEGMENTS[3]], { label: '₦100–₦1,000' })
  for (const index of TRY_AGAIN_SEGMENTS) assert.deepEqual(segments[index], { label: 'Try again' })
  assert.ok(segments.some((segment) => segment.label.includes('₦')))
})

test('whole naira labels carry no decimals and fractional amounts are kept', () => {
  const whole = buildWheelSegments(event({ fixed_prizes: [250000, 500000, 1000000] }))
  assert.equal(whole[PRIZE_SEGMENTS[0]].label, '₦250,000')
  assert.equal(whole[PRIZE_SEGMENTS[1]].label, '₦500,000')
  assert.equal(whole[PRIZE_SEGMENTS[2]].label, '₦1,000,000')

  const fractional = buildWheelSegments(event({ fixed_prizes: [250.5, '1500', 3200.25], random_min: '50.5', random_max: 2750 }))
  assert.deepEqual(fractional[PRIZE_SEGMENTS[0]], { label: '₦250.5', amountNaira: 250.5 })
  assert.deepEqual(fractional[PRIZE_SEGMENTS[1]], { label: '₦1,500', amountNaira: 1500 })
  assert.deepEqual(fractional[PRIZE_SEGMENTS[2]], { label: '₦3,200.25', amountNaira: 3200.25 })
  assert.equal(fractional[PRIZE_SEGMENTS[3]].label, '₦50.5–₦2,750')
})

test('returns the static fallback labels when there is no event', () => {
  for (const missing of [null, undefined]) {
    const segments = buildWheelSegments(missing)
    assert.equal(segments.length, 8)
    assert.deepEqual(segments.map((segment) => segment.label), ['Prize', 'Try again', 'Prize', 'Try again', 'Prize', 'Try again', 'Prize', 'Try again'])
    assert.ok(segments.every((segment) => segment.amountNaira === undefined))
  }
})

test('missing, empty or malformed fixed_prizes falls back without throwing or inventing amounts', () => {
  const malformed = [undefined, null, [], 'oops', {}, [1000], [1000, 'nope', 5000], [1000, -5, 5000], [1000, 5000, Number.NaN], [1000, 5000, 10000, 20000]]
  for (const fixed_prizes of malformed) {
    const segments = buildWheelSegments(event({ fixed_prizes }))
    assert.equal(segments.length, 8)
    for (const index of PRIZE_SEGMENTS.slice(0, 3)) {
      assert.ok(['Prize', '₦1,000', '₦5,000', '₦10,000'].includes(segments[index].label), `unexpected label for ${String(fixed_prizes)}`)
      if (segments[index].label === 'Prize') assert.equal(segments[index].amountNaira, undefined)
    }
    assert.equal(segments[PRIZE_SEGMENTS[3]].label, '₦100–₦1,000')
  }

  const partial = buildWheelSegments(event({ fixed_prizes: [1000, 'not-a-number', 5000] }))
  assert.deepEqual(partial[PRIZE_SEGMENTS[0]], { label: '₦1,000', amountNaira: 1000 })
  assert.deepEqual(partial[PRIZE_SEGMENTS[1]], { label: 'Prize' })
  assert.deepEqual(partial[PRIZE_SEGMENTS[2]], { label: '₦5,000', amountNaira: 5000 })
})

test('malformed random range falls back to the generic prize label', () => {
  for (const range of [{ random_min: undefined, random_max: undefined }, { random_min: 1000, random_max: 100 }, { random_min: 'x', random_max: 1000 }, { random_min: -1, random_max: 1000 }]) {
    const segments = buildWheelSegments(event(range))
    assert.equal(segments.length, 8)
    assert.deepEqual(segments[PRIZE_SEGMENTS[3]], { label: 'Prize' })
  }
})

test('zero values are treated as unconfigured, never rendered as a Naira prize', () => {
  const segments = buildWheelSegments(event({ fixed_prizes: [0, 0, 0], random_min: 0, random_max: 0 }))
  assert.equal(segments.length, 8)
  for (const index of PRIZE_SEGMENTS) assert.deepEqual(segments[index], { label: 'Prize' })
  assert.ok(segments.every((segment) => !segment.label.includes('₦')))
  for (const index of TRY_AGAIN_SEGMENTS) assert.equal(segments[index].label, 'Try again')
})
