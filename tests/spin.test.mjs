import assert from 'node:assert/strict'
import test from 'node:test'
import { countdown, historyOutcomeLabel, parseSpinRpcResult, resolveSpinPageState } from '../lib/spin.ts'

const NOW = Date.parse('2027-01-01T12:00:00.000Z')
const past = '2026-12-31T12:00:00.000Z'
const future = '2027-01-02T12:00:00.000Z'

const liveEvent = (overrides = {}) => ({
  status: 'live',
  starts_at: past,
  ends_at: future,
  spins_per_user: 1,
  eligibility: 'all',
  ...overrides,
})

const pageOptions = (overrides = {}) => ({
  qualified: true,
  spinsUsed: 0,
  now: NOW,
  ...overrides,
})

test('RPC error payloads are rejections with 409, never try-again', () => {
  for (const message of ['Already spun', 'Prize cap reached', 'The event has ended', 'Not eligible: complete qualification', 'Spin is not active']) {
    assert.deepEqual(parseSpinRpcResult({ error: message }), { ok: false, error: message, status: 409 })
  }
})

test('Event not found is a 404 rejection', () => {
  assert.deepEqual(parseSpinRpcResult({ error: 'Event not found' }), { ok: false, error: 'Event not found', status: 404 })
})

test('null, empty and unknown shapes are 502 errors', () => {
  for (const payload of [null, undefined, {}, [], { error: '' }, { outcome: 'mystery' }, { outcome: 'win', amount_naira: 0 }, { outcome: 'win', amount_naira: 'abc' }]) {
    const parsed = parseSpinRpcResult(payload)
    assert.equal(parsed.ok, false)
    assert.equal(parsed.status, 502)
    assert.equal(parsed.error, 'Unable to spin')
  }
})

test('array-wrapped RPC payloads are accepted', () => {
  assert.deepEqual(parseSpinRpcResult([{ error: 'Prize cap reached' }]), { ok: false, error: 'Prize cap reached', status: 409 })
  assert.deepEqual(parseSpinRpcResult([{ outcome: 'win', amount_naira: 5000, winner_number: 2, notify_email: true }]), {
    ok: true,
    outcome: 'win',
    amountNaira: 5000,
    winnerNumber: 2,
    notifyEmail: true,
  })
})

test('win payload maps amount, winner number and notify flag', () => {
  const parsed = parseSpinRpcResult({ outcome: 'win', amount_naira: 5000, winner_number: 2, notify_email: true, event_status: 'live' })
  assert.deepEqual(parsed, { ok: true, outcome: 'win', amountNaira: 5000, winnerNumber: 2, notifyEmail: true })
})

test('try_again maps to try-again and carries notify_email false', () => {
  const parsed = parseSpinRpcResult({ outcome: 'try_again', amount_naira: 0, winner_number: null, notify_email: false })
  assert.deepEqual(parsed, { ok: true, outcome: 'try-again', amountNaira: 0, winnerNumber: null, notifyEmail: false })
})

test('notify_email false is carried through on a win', () => {
  const parsed = parseSpinRpcResult({ outcome: 'win', amount_naira: 1000, winner_number: 1, notify_email: false })
  assert.equal(parsed.ok, true)
  assert.equal(parsed.notifyEmail, false)
})

test('resolveSpinPageState returns Ready to spin for an eligible live event', () => {
  assert.deepEqual(resolveSpinPageState(liveEvent(), pageOptions()), { canSpin: true, reason: 'Ready to spin' })
  assert.deepEqual(resolveSpinPageState(liveEvent({ ends_at: null }), pageOptions()), { canSpin: true, reason: 'Ready to spin' })
})

test('resolveSpinPageState ignores awarded_naira once status is live', () => {
  const settled = liveEvent({ awarded_naira: 999999, cap_naira: 100 })
  assert.deepEqual(resolveSpinPageState(settled, pageOptions()), { canSpin: true, reason: 'Ready to spin' })
})

test('resolveSpinPageState blocks every non-spinnable branch', () => {
  const futureStart = new Date(NOW + 90 * 60 * 1000).toISOString()
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ starts_at: futureStart }), pageOptions()),
    { canSpin: false, reason: `Starts in ${countdown(futureStart, NOW)}` },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ status: 'cap_reached' }), pageOptions()),
    { canSpin: false, reason: 'Prize cap reached' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ status: 'ended' }), pageOptions()),
    { canSpin: false, reason: 'The event has ended' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ ends_at: past }), pageOptions()),
    { canSpin: false, reason: 'The event has ended' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ status: 'scheduled' }), pageOptions()),
    { canSpin: false, reason: 'Not active' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ status: 'draft' }), pageOptions()),
    { canSpin: false, reason: 'Not active' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ eligibility: 'qualified' }), pageOptions({ qualified: false })),
    { canSpin: false, reason: 'Not eligible: complete qualification' },
  )
  assert.deepEqual(
    resolveSpinPageState(liveEvent({ spins_per_user: 2 }), pageOptions({ spinsUsed: 2 })),
    { canSpin: false, reason: 'Already spun' },
  )
})

test('resolveSpinPageState ordering: not started beats everything, cap_reached beats ended', () => {
  const futureStart = new Date(NOW + 2 * 60 * 60 * 1000).toISOString()
  assert.equal(
    resolveSpinPageState(
      liveEvent({ starts_at: futureStart, status: 'cap_reached', ends_at: past, eligibility: 'qualified' }),
      pageOptions({ qualified: false, spinsUsed: 99 }),
    ).reason.startsWith('Starts in '),
    true,
  )
  assert.deepEqual(
    resolveSpinPageState(
      liveEvent({ status: 'cap_reached', ends_at: past }),
      pageOptions({ qualified: false, spinsUsed: 99 }),
    ),
    { canSpin: false, reason: 'Prize cap reached' },
  )
  assert.deepEqual(
    resolveSpinPageState(
      liveEvent({ status: 'ended', ends_at: past }),
      pageOptions({ qualified: false, spinsUsed: 99 }),
    ),
    { canSpin: false, reason: 'The event has ended' },
  )
  assert.deepEqual(
    resolveSpinPageState(
      liveEvent({ status: 'scheduled', eligibility: 'qualified' }),
      pageOptions({ qualified: false, spinsUsed: 99 }),
    ),
    { canSpin: false, reason: 'Not active' },
  )
  assert.deepEqual(
    resolveSpinPageState(
      liveEvent({ eligibility: 'qualified', spins_per_user: 1 }),
      pageOptions({ qualified: false, spinsUsed: 5 }),
    ),
    { canSpin: false, reason: 'Not eligible: complete qualification' },
  )
})

test('historyOutcomeLabel formats wins and normalises both losing spellings', () => {
  assert.equal(historyOutcomeLabel('win', 1000), 'Won ₦1,000')
  assert.equal(historyOutcomeLabel('win', '2500'), 'Won ₦2,500')
  assert.equal(historyOutcomeLabel('try_again', 0), 'No win')
  assert.equal(historyOutcomeLabel('try-again', 0), 'No win')
  assert.equal(historyOutcomeLabel('try_again', 500), 'No win')
  assert.equal(historyOutcomeLabel(null, 0), 'No win')
})
