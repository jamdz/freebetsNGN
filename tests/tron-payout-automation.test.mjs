import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { registerHooks } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { createFakeDb } from './helpers/fake-supabase.mjs'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { url: 'data:text/javascript,export%20%7B%7D', shortCircuit: true }
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const automation = await import('../lib/server/tron/automation.ts')
const rules = await import('../lib/tron/payout-automation.ts')
const cron = await import('../lib/server/tron/cron.ts')
const cronAuth = await import('../lib/tron/cron-auth.ts')

const NOW = 1_800_000_000_000
const iso = (ms) => new Date(ms).toISOString()
const TO = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'
const WALLET = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
const ACTOR = 'cron'
const NGN_PER_TRX_MICRO = 350_000_000n // 350 NGN per TRX
const AMOUNT_NAIRA = 2000n
const FINAL_SUN = (AMOUNT_NAIRA * 1_000_000n * 1_000_000n) / NGN_PER_TRX_MICRO // 5_714_285n
const DAY_MS = 24 * 60 * 60 * 1000

const BASE_SETTINGS = {
  id: true,
  mode: 'automatic',
  paused: false,
  automation_enabled: true,
  max_per_withdrawal_ngn: null,
  per_user_daily_ngn: null,
  global_daily_ngn: null,
  batch_max_items: 5,
  fee_buffer_sun: '1500000',
  low_trx_alert_sun: '1000000',
  review_threshold_ngn: '5000',
  deviation_pct: 10,
  rate_mode: 'manual',
  manual_trx_usd_micro: null,
  manual_ngn_per_usd_micro: null,
  markup_pct: 0,
  rate_max_age_minutes: 15,
  explorer_base: null,
  paused_reason: null,
  paused_at: null,
  paused_by: null,
  updated_by: null,
  updated_at: iso(NOW),
}

const rateOf = () => ({
  ngnPerTrxMicro: NGN_PER_TRX_MICRO,
  usdPerTrxMicro: 100_000n,
  baseNgnPerTrxMicro: NGN_PER_TRX_MICRO,
  baseUsdPerTrxMicro: 100_000n,
  source: 'manual',
  at: iso(NOW),
  ageMinutes: 0,
  markupPct: 0,
})

function successInfo(txid) {
  return { id: txid, blockNumber: 123_456, fee: 1_100, receipt: { result: 'SUCCESS' } }
}

function makeItem(overrides = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    withdrawal_id: 'w1',
    user_id: 'u1',
    network: 'nile',
    address: TO,
    is_new_address: false,
    status: 'awaiting_approval',
    review_reason: null,
    rate_override_approved: false,
    estimate_trx_sun: FINAL_SUN.toString(),
    quote_ngn_per_trx_micro: null,
    quote_usd_per_trx_micro: null,
    quote_rate_source: null,
    quote_rate_at: null,
    final_trx_sun: null,
    final_ngn_per_trx_micro: null,
    final_usd_per_trx_micro: null,
    final_rate_source: null,
    final_rate_at: null,
    txid: null,
    signed_tx: null,
    attempt_count: 0,
    last_error: null,
    last_attempt_at: null,
    fee_sun: null,
    sent_at: null,
    created_at: iso(NOW - 3 * 60 * 60 * 1000),
    updated_at: iso(NOW - 3 * 60 * 60 * 1000),
    ...overrides,
  }
}

function makeWithdrawal(overrides = {}) {
  return {
    id: 'w1',
    user_id: 'u1',
    method: 'tron',
    amount_naira: AMOUNT_NAIRA.toString(),
    status: 'pending',
    reference: 'FBT-W1',
    created_at: iso(NOW - 30 * 60 * 1000),
    ...overrides,
  }
}

function makeProfile(overrides = {}) {
  return { id: 'u1', status: 'active', created_at: iso(NOW - 365 * DAY_MS), ...overrides }
}

function makeAutoWorld(overrides = {}) {
  const state = {
    creates: [],
    broadcasts: [],
    logs: [],
    notifications: [],
    emails: [],
    refreshCalls: 0,
    infos: new Map(),
    rpcActions: [],
    balance: overrides.balance ?? 100_000_000n,
  }

  const settingsRow = { ...BASE_SETTINGS, ...(overrides.settings ?? {}) }
  const lockRow = overrides.lock ?? { id: true, locked_at: null, locked_by: null, updated_at: iso(NOW) }

  const db = createFakeDb({
    tables: {
      tron_payout_settings: [settingsRow],
      tron_payout_lock: [lockRow],
      tron_payout_batches: (overrides.batches ?? []).map((row, index) => ({ id: `batch-${index + 1}`, network: 'nile', trigger: 'cron', ...row })),
      tron_payout_items: (overrides.items ?? [makeItem()]).map((row) => ({ ...row })),
      withdrawals: (overrides.withdrawals ?? [makeWithdrawal()]).map((row) => ({ ...row })),
      profiles: (overrides.profiles ?? [makeProfile()]).map((row) => ({ ...row })),
      tron_blocked_addresses: overrides.blocked ?? [],
    },
    rpc: async (fn, params, fake) => {
      if (fn !== 'admin_update_withdrawal') return { data: null, error: null }
      state.rpcActions.push({ action: params.p_action, withdrawalId: params.p_withdrawal_id, reference: params.p_reference, admin: params.p_admin })
      const withdrawal = fake.rows('withdrawals').find((row) => row.id === params.p_withdrawal_id)
      if (!withdrawal) return { data: null, error: { message: 'Withdrawal not found' } }
      if (params.p_action === 'approve') { withdrawal.status = 'approved'; return { data: { ok: true }, error: null } }
      if (params.p_action === 'processing') { withdrawal.status = 'processing'; return { data: { ok: true }, error: null } }
      if (params.p_action === 'mark_sent') {
        withdrawal.status = 'sent'
        withdrawal.provider_reference = params.p_reference
        return { data: { ok: true }, error: null }
      }
      if (params.p_action === 'fail') { withdrawal.status = 'failed'; return { data: { ok: true }, error: null } }
      if (params.p_action === 'retry') { withdrawal.status = 'approved'; return { data: { ok: true }, error: null } }
      return { data: { ok: true }, error: null }
    },
  })

  let createCounter = 0
  const deps = {
    now: () => NOW,
    sleep: async () => {},
    log: (event, info) => state.logs.push({ event, info }),
    getNetwork: () => 'nile',
    canUseNetwork: () => true,
    loadSettings: async () => ({ ...db.rows('tron_payout_settings')[0] }),
    resolveRate: async () => ({ rate: rateOf() }),
    refreshRate: async () => {
      state.refreshCalls += 1
      if (overrides.refreshError) return { error: overrides.refreshError }
      return { rate: rateOf() }
    },
    emailAdmin: async (input) => state.emails.push(input),
    getWallet: async () => ({
      configured: true,
      address: WALLET,
      fingerprint: 'fp',
      key_set: true,
      key_version: 1,
      network: 'nile',
      updated_at: iso(NOW),
      updated_by: ACTOR,
    }),
    sign: async ({ unsigned }) => ({ ok: true, signature: `sig-${unsigned.txID}` }),
    getBalanceSun: async () => state.balance,
    createTransfer: async ({ amountSun }) => {
      createCounter += 1
      if (overrides.createFails) throw new Error('build failed')
      const txid = `tx-new-${createCounter}`
      state.creates.push({ txid, amountSun: amountSun.toString() })
      return {
        txID: txid,
        raw_data: { expiration: NOW + 60_000, contract: [{ type: 'TransferContract' }] },
        raw_data_hex: 'ab'.repeat(42),
        visible: true,
      }
    },
    estimateChainFeeSun: async () => 0n,
    broadcast: async (network, signed) => {
      state.broadcasts.push({ txid: signed.txID })
      return { ok: true, duplicate: false, txid: signed.txID }
    },
    getTxInfo: async (network, txid) => state.infos.get(txid) ?? null,
    notify: async (event, userId, payload) => state.notifications.push({ event, userId, payload }),
  }

  return { db, deps, state }
}

function run(world) {
  return automation.runTronAutomaticBatch({ db: world.db, deps: world.deps, actor: ACTOR, trigger: 'cron' })
}

const itemOf = (world, withdrawalId) => world.db.rows('tron_payout_items').find((row) => row.withdrawal_id === withdrawalId)
const withdrawalOf = (world, withdrawalId) => world.db.rows('withdrawals').find((row) => row.id === withdrawalId)
const settingsRow = (world) => world.db.rows('tron_payout_settings')[0]

// ---------------------------------------------------------------------------------------------
// Cron auth
// ---------------------------------------------------------------------------------------------

test('cron: only the CRON_SECRET bearer token may run the batch', async () => {
  let runs = 0
  const runner = async () => {
    runs += 1
    return { batch: { status: 'completed' } }
  }

  assert.equal((await cron.handleTronPayoutCron({ authorization: null, secret: 's3cret', run: runner })).status, 401)
  assert.equal((await cron.handleTronPayoutCron({ authorization: 'Bearer wrong', secret: 's3cret', run: runner })).status, 401)
  assert.equal((await cron.handleTronPayoutCron({ authorization: 'S3CRET', secret: 's3cret', run: runner })).status, 401)
  assert.equal((await cron.handleTronPayoutCron({ authorization: 'Basic s3cret', secret: 's3cret', run: runner })).status, 401)
  assert.equal((await cron.handleTronPayoutCron({ authorization: 'Bearer s3cret', secret: undefined, run: runner })).status, 401)
  assert.equal((await cron.handleTronPayoutCron({ authorization: 'Bearer s3cret', secret: '', run: runner })).status, 401)
  assert.equal(runs, 0, 'unauthorized requests must never start a batch')

  const ok = await cron.handleTronPayoutCron({ authorization: 'Bearer s3cret', secret: 's3cret', run: runner })
  assert.equal(ok.status, 200)
  assert.equal(runs, 1)
  assert.deepEqual(ok.body, { batch: { status: 'completed' } })

  const failed = await cron.handleTronPayoutCron({
    authorization: 'Bearer s3cret',
    secret: 's3cret',
    run: async () => { throw new Error('boom') },
  })
  assert.equal(failed.status, 500)

  assert.equal(cronAuth.cronAuthorized('Bearer abc', 'abc'), true)
  assert.equal(cronAuth.cronAuthorized('Bearer abc', 'abcd'), false)
  assert.equal(cronAuth.cronAuthorized('bearer abc', 'abc'), false)
})

test('cron: route uses the Node runtime, sets maxDuration and is scheduled in vercel.json', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const route = readFileSync(path.join(here, '../app/api/cron/tron-payouts/route.ts'), 'utf8')
  assert.match(route, /export const runtime = 'nodejs'/)
  assert.match(route, /export const maxDuration = \d+/)
  assert.match(route, /process\.env\.CRON_SECRET/)
  assert.match(route, /handleTronPayoutCron/)
  assert.match(route, /runTronPayoutCron/)

  const vercel = JSON.parse(readFileSync(path.join(here, '../vercel.json'), 'utf8'))
  const entry = (vercel.crons ?? []).find((cronEntry) => cronEntry.path === '/api/cron/tron-payouts')
  assert.ok(entry, 'vercel.json must schedule /api/cron/tron-payouts')
  assert.equal(typeof entry.schedule, 'string')
})

// ---------------------------------------------------------------------------------------------
// Disabled states
// ---------------------------------------------------------------------------------------------

test('automatic lane: manual mode, automation off and paused each skip without sending', async () => {
  const cases = [
    [{ mode: 'manual', automation_enabled: false }, 'manual_mode'],
    [{ mode: 'automatic', automation_enabled: false }, 'automation_disabled'],
    [{ mode: 'automatic', automation_enabled: true, paused: true }, 'paused'],
  ]
  for (const [settings, reason] of cases) {
    const world = makeAutoWorld({ settings })
    const result = await run(world)
    assert.equal(result.status, 'skipped', reason)
    assert.equal(result.reason, reason)
    assert.equal(result.sent, 0)
    assert.equal(world.state.broadcasts.length, 0)
    assert.equal(world.state.creates.length, 0)
    assert.equal(world.state.rpcActions.length, 0, `${reason}: nothing may be approved or sent`)
    assert.equal(world.db.rows('tron_payout_batches').length, 0, `${reason}: no batch is logged`)
    assert.equal(itemOf(world, 'w1').status, 'awaiting_approval')
    assert.equal(settingsRow(world).paused, settings.paused === true)
  }
})

// ---------------------------------------------------------------------------------------------
// Happy path, rate refresh and batch log
// ---------------------------------------------------------------------------------------------

test('automatic lane: sends an eligible requested payout through processItem and logs the batch', async () => {
  const world = makeAutoWorld()
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))

  const result = await run(world)
  assert.equal(result.status, 'completed')
  assert.equal(result.sent, 1)
  assert.equal(result.failed, 0)
  assert.equal(result.attempted, 1)
  assert.equal(result.breaker, null)
  assert.equal(world.state.refreshCalls, 1, 'the rate is refreshed once at the start of the run')
  assert.equal(world.state.broadcasts.length, 1)
  assert.equal(world.state.rpcActions.some((call) => call.action === 'approve'), true)
  assert.equal(itemOf(world, 'w1').status, 'sent')
  assert.equal(withdrawalOf(world, 'w1').status, 'sent')

  const batches = world.db.rows('tron_payout_batches')
  assert.equal(batches.length, 1)
  const batch = batches[0]
  assert.equal(batch.trigger, 'cron')
  assert.equal(batch.network, 'nile')
  assert.equal(batch.actor, ACTOR)
  assert.equal(batch.items, 1)
  assert.equal(batch.sent, 1)
  assert.equal(batch.failed, 0)
  assert.equal(batch.total_trx_sun, FINAL_SUN.toString())
  assert.equal(batch.remaining_balance_sun, '100000000')
  assert.equal(batch.breaker_tripped, false)
  assert.ok(batch.started_at)
  assert.ok(batch.finished_at)

  const lock = world.db.rows('tron_payout_lock')[0]
  assert.equal(lock.locked_at, null)
  assert.equal(lock.locked_by, null)
})

test('rate refresh runs even when there is nothing to send and the batch log records the run', async () => {
  const world = makeAutoWorld({ items: [], withdrawals: [], profiles: [] })
  const result = await run(world)
  assert.equal(result.status, 'completed')
  assert.equal(world.state.refreshCalls, 1)
  assert.equal(world.state.broadcasts.length, 0)
  const batches = world.db.rows('tron_payout_batches')
  assert.equal(batches.length, 1)
  assert.equal(batches[0].items, 0)
  assert.equal(batches[0].sent, 0)
  assert.equal(batches[0].total_trx_sun, '0')
})

// ---------------------------------------------------------------------------------------------
// Overlapping runs
// ---------------------------------------------------------------------------------------------

test('overlap: a held lock skips the run and a stale lock is taken over', async () => {
  const held = makeAutoWorld({ lock: { id: true, locked_at: iso(NOW - 60_000), locked_by: 'other-run', updated_at: iso(NOW - 60_000) } })
  const skipped = await run(held)
  assert.equal(skipped.status, 'skipped')
  assert.equal(skipped.reason, 'already_running')
  assert.equal(held.state.broadcasts.length, 0)
  assert.equal(held.db.rows('tron_payout_batches').length, 0)
  assert.equal(held.db.rows('tron_payout_lock')[0].locked_by, 'other-run', 'a skipped run must not touch the existing lock')

  const stale = makeAutoWorld({ lock: { id: true, locked_at: iso(NOW - 16 * 60_000), locked_by: 'crashed-run', updated_at: iso(NOW - 16 * 60_000) } })
  stale.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  const taken = await run(stale)
  assert.equal(taken.status, 'completed')
  assert.equal(taken.sent, 1)
  assert.equal(stale.db.rows('tron_payout_lock')[0].locked_at, null)
})

test('overlap: two concurrent runs send exactly once', async () => {
  const world = makeAutoWorld()
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  const [first, second] = await Promise.all([run(world), run(world)])
  const statuses = [first.status, second.status].sort()
  assert.deepEqual(statuses, ['completed', 'skipped'])
  assert.equal(world.state.broadcasts.length, 1, 'only one run may broadcast')
  assert.equal(world.db.rows('tron_payout_batches').length, 1)
  assert.equal(itemOf(world, 'w1').status, 'sent')
})

// ---------------------------------------------------------------------------------------------
// Threshold and auto-rule routing
// ---------------------------------------------------------------------------------------------

test('auto rules: only payouts inside the threshold reach the send loop; the rest move to manual review', async () => {
  const world = makeAutoWorld({
    settings: { review_threshold_ngn: '5000', batch_max_items: 10 },
    withdrawals: [
      makeWithdrawal({ id: 'w1', user_id: 'u1', amount_naira: '2000' }),
      makeWithdrawal({ id: 'w2', user_id: 'u2', amount_naira: '6000' }),
      makeWithdrawal({ id: 'w3', user_id: 'u3', amount_naira: '2000' }),
      makeWithdrawal({ id: 'w4', user_id: 'u4', amount_naira: '2000' }),
      makeWithdrawal({ id: 'w5', user_id: 'u5', amount_naira: '2000' }),
    ],
    items: [
      makeItem({ id: 'i1', withdrawal_id: 'w1', user_id: 'u1', created_at: iso(NOW - 5 * 60_000) }),
      makeItem({ id: 'i2', withdrawal_id: 'w2', user_id: 'u2', created_at: iso(NOW - 4 * 60_000) }),
      makeItem({ id: 'i3', withdrawal_id: 'w3', user_id: 'u3', is_new_address: true, created_at: iso(NOW - 3 * 60_000) }),
      makeItem({ id: 'i4', withdrawal_id: 'w4', user_id: 'u4', created_at: iso(NOW - 2 * 60_000) }),
      makeItem({ id: 'i5', withdrawal_id: 'w5', user_id: 'u5', created_at: iso(NOW - 60_000) }),
    ],
    profiles: [
      makeProfile({ id: 'u1' }),
      makeProfile({ id: 'u2' }),
      makeProfile({ id: 'u3' }),
      makeProfile({ id: 'u4', created_at: iso(NOW - 2 * DAY_MS) }),
      makeProfile({ id: 'u5', status: 'suspended' }),
    ],
  })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))

  const result = await run(world)
  assert.equal(result.sent, 1)
  assert.equal(result.attempted, 1)
  assert.equal(result.heldForReview, 4)
  assert.equal(world.state.broadcasts.length, 1)

  assert.equal(itemOf(world, 'w1').status, 'sent')
  assert.equal(itemOf(world, 'w2').status, 'manual_review')
  assert.equal(itemOf(world, 'w2').review_reason, 'above_review_threshold')
  assert.equal(itemOf(world, 'w3').status, 'manual_review')
  assert.equal(itemOf(world, 'w3').review_reason, 'new_address')
  assert.equal(itemOf(world, 'w4').status, 'manual_review')
  assert.equal(itemOf(world, 'w4').review_reason, 'new_account')
  assert.equal(itemOf(world, 'w5').status, 'manual_review')
  assert.equal(itemOf(world, 'w5').review_reason, 'account_flagged')
  assert.equal(world.db.rows('tron_payout_batches')[0].held_for_review, 4)

  // A second run never re-sends or re-approves the items held for manual review.
  const second = await run(world)
  assert.equal(second.sent, 0)
  assert.equal(world.state.broadcasts.length, 1)
})

test('auto rules: an unset review threshold fails closed into manual review', async () => {
  const world = makeAutoWorld({ settings: { review_threshold_ngn: null } })
  const result = await run(world)
  assert.equal(result.sent, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(itemOf(world, 'w1').status, 'manual_review')
  assert.equal(itemOf(world, 'w1').review_reason, 'auto_threshold_unset')
})

test('auto rules: daily caps route the payout to manual review instead of sending', async () => {
  const world = makeAutoWorld({ settings: { per_user_daily_ngn: '1500' } })
  const result = await run(world)
  assert.equal(result.sent, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(itemOf(world, 'w1').status, 'manual_review')
  assert.equal(itemOf(world, 'w1').review_reason, 'caps_exceeded')
})

test('batch size: oldest requested items go first and leftovers wait for the next run', async () => {
  const world = makeAutoWorld({
    settings: { batch_max_items: 1 },
    withdrawals: [
      makeWithdrawal({ id: 'w1', user_id: 'u1' }),
      makeWithdrawal({ id: 'w2', user_id: 'u2' }),
    ],
    items: [
      makeItem({ id: 'i2', withdrawal_id: 'w2', user_id: 'u2', created_at: iso(NOW - 30_000) }),
      makeItem({ id: 'i1', withdrawal_id: 'w1', user_id: 'u1', created_at: iso(NOW - 600_000) }),
    ],
    profiles: [makeProfile({ id: 'u1' }), makeProfile({ id: 'u2' })],
  })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  world.state.infos.set('tx-new-2', successInfo('tx-new-2'))

  const first = await run(world)
  assert.equal(first.sent, 1)
  assert.equal(withdrawalOf(world, 'w1').status, 'sent')
  assert.equal(itemOf(world, 'w2').status, 'awaiting_approval', 'a leftover stays requested for the next run')
  assert.equal(world.state.broadcasts.length, 1)

  const second = await run(world)
  assert.equal(second.sent, 1)
  assert.equal(itemOf(world, 'w2').status, 'sent')
  assert.equal(world.state.broadcasts.length, 2)
})

// ---------------------------------------------------------------------------------------------
// Circuit breaker
// ---------------------------------------------------------------------------------------------

test('breaker: low TRX balance pauses payouts before staging and emails the admin', async () => {
  const world = makeAutoWorld({ settings: { low_trx_alert_sun: '50000000' }, balance: 10_000_000n })
  const result = await run(world)
  assert.equal(result.status, 'completed')
  assert.equal(result.breaker?.tripped, true)
  assert.equal(result.breaker?.reason, 'low_balance')
  assert.equal(result.sent, 0)
  assert.equal(world.state.creates.length, 0)
  assert.equal(world.state.broadcasts.length, 0)

  const settings = settingsRow(world)
  assert.equal(settings.paused, true)
  assert.equal(settings.paused_reason, 'low_balance')
  assert.equal(settings.paused_by, 'circuit_breaker')
  assert.ok(settings.paused_at)

  assert.equal(world.state.emails.length, 1)
  assert.match(world.state.emails[0].subject, /paused/i)
  assert.match(world.state.emails[0].text, /low balance/i)

  const batch = world.db.rows('tron_payout_batches')[0]
  assert.equal(batch.breaker_tripped, true)
  assert.equal(batch.breaker_reason, 'low_balance')
  assert.equal(batch.items, 0)
  assert.equal(itemOf(world, 'w1').status, 'awaiting_approval')
})

test('breaker: a stale rate pauses payouts and emails the admin', async () => {
  const world = makeAutoWorld({ refreshError: 'TRX rate is stale (older than 15 minutes).' })
  const result = await run(world)
  assert.equal(result.breaker?.reason, 'stale_rate')
  assert.equal(result.sent, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(settingsRow(world).paused, true)
  assert.equal(settingsRow(world).paused_reason, 'stale_rate')
  assert.equal(world.state.emails.length, 1)
  assert.match(world.state.emails[0].text, /stale/i)
  assert.equal(itemOf(world, 'w1').status, 'awaiting_approval', 'nothing may be held for review while the breaker is tripped')
})

test('breaker: a spike in TRX withdrawal requests pauses payouts', async () => {
  const spike = Array.from({ length: 19 }, (_, index) => makeWithdrawal({
    id: `spike-${index}`,
    user_id: `spike-user-${index}`,
    status: 'sent',
    created_at: iso(NOW - 5 * 60_000),
  }))
  const world = makeAutoWorld({ withdrawals: [makeWithdrawal({ id: 'w1' }), ...spike] })
  const result = await run(world)
  assert.equal(result.breaker?.reason, 'request_spike')
  assert.equal(result.sent, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(settingsRow(world).paused, true)
  assert.equal(settingsRow(world).paused_reason, 'request_spike')
  assert.equal(world.state.emails.length, 1)
})

test('breaker: three consecutive failed sends pause payouts mid-batch', async () => {
  const world = makeAutoWorld({
    settings: { low_trx_alert_sun: '0', batch_max_items: 3 },
    balance: 1_000_000n, // 1 TRX: below amount + fee buffer, so every send fails as insufficient_balance
    withdrawals: [
      makeWithdrawal({ id: 'w1', user_id: 'u1' }),
      makeWithdrawal({ id: 'w2', user_id: 'u2' }),
      makeWithdrawal({ id: 'w3', user_id: 'u3' }),
    ],
    items: [
      makeItem({ id: 'i1', withdrawal_id: 'w1', user_id: 'u1', created_at: iso(NOW - 3 * 60_000) }),
      makeItem({ id: 'i2', withdrawal_id: 'w2', user_id: 'u2', created_at: iso(NOW - 2 * 60_000) }),
      makeItem({ id: 'i3', withdrawal_id: 'w3', user_id: 'u3', created_at: iso(NOW - 60_000) }),
    ],
    profiles: [makeProfile({ id: 'u1' }), makeProfile({ id: 'u2' }), makeProfile({ id: 'u3' })],
  })

  const result = await run(world)
  assert.equal(result.sent, 0)
  assert.equal(result.failed, 3)
  assert.equal(result.breaker?.tripped, true)
  assert.equal(result.breaker?.reason, 'consecutive_failures')
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(settingsRow(world).paused, true)
  assert.equal(settingsRow(world).paused_reason, 'consecutive_failures')
  assert.equal(world.state.emails.length, 1)
  assert.match(world.state.emails[0].text, /3 consecutive/i)

  const batch = world.db.rows('tron_payout_batches')[0]
  assert.equal(batch.breaker_tripped, true)
  assert.equal(batch.breaker_reason, 'consecutive_failures')
  assert.equal(batch.failed, 3)
  assert.equal(batch.sent, 0)
})

test('breaker: failures from earlier batches count toward the streak', async () => {
  const world = makeAutoWorld({
    settings: { low_trx_alert_sun: '0' },
    balance: 1_000_000n,
    batches: [
      { sent: 0, failed: 1, started_at: iso(NOW - 2 * 60 * 60_000) },
      { sent: 0, failed: 1, started_at: iso(NOW - 60 * 60_000) },
    ],
  })
  const result = await run(world)
  assert.equal(result.failed, 1)
  assert.equal(result.breaker?.reason, 'consecutive_failures')
  assert.equal(settingsRow(world).paused, true)
  assert.equal(world.state.emails.length, 1)
})

test('breaker: a successful send ends the failure streak', async () => {
  const world = makeAutoWorld({
    batches: [
      { sent: 0, failed: 2, started_at: iso(NOW - 60 * 60_000) },
    ],
  })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  const result = await run(world)
  assert.equal(result.sent, 1)
  assert.equal(result.breaker, null)
  assert.equal(settingsRow(world).paused, false)
  assert.equal(world.state.emails.length, 0)
})

test('breaker: an unexpected chain error stops the batch and pauses payouts', async () => {
  const world = makeAutoWorld({ createFails: true })
  const result = await run(world)
  assert.equal(result.failed, 1)
  assert.equal(result.breaker?.tripped, true)
  assert.equal(result.breaker?.reason, 'chain_error')
  assert.equal(settingsRow(world).paused, true)
  assert.equal(settingsRow(world).paused_reason, 'chain_error')
  assert.equal(world.state.emails.length, 1)
  assert.match(world.state.emails[0].subject, /chain error/i)
  assert.equal(world.db.rows('tron_payout_batches')[0].breaker_reason, 'chain_error')
})

test('breaker rules: every trigger trips on its own and a clean state does not', () => {
  const clean = { consecutiveFailures: 0, balanceSun: 100_000_000n, lowTrxAlertSun: 10_000_000n, rateFresh: true, requestsLastHour: 3 }
  assert.equal(rules.evaluateBreaker(clean).tripped, false)
  assert.equal(rules.evaluateBreaker({ ...clean, consecutiveFailures: 3 }).reason, 'consecutive_failures')
  assert.equal(rules.evaluateBreaker({ ...clean, balanceSun: 9_999_999n }).reason, 'low_balance')
  assert.equal(rules.evaluateBreaker({ ...clean, rateFresh: false }).reason, 'stale_rate')
  assert.equal(rules.evaluateBreaker({ ...clean, requestsLastHour: 20 }).reason, 'request_spike')
  assert.equal(rules.evaluateBreaker({ ...clean, unexpectedChainCodes: ['node_unavailable'] }).reason, 'chain_error')
  // A low balance alert of 0 disables that trigger.
  assert.equal(rules.evaluateBreaker({ ...clean, balanceSun: 0n, lowTrxAlertSun: 0n }).tripped, false)

  assert.equal(rules.consecutiveFailuresFromBatches([{ sent: 1, failed: 0 }, { sent: 0, failed: 2 }]), 0)
  assert.equal(rules.consecutiveFailuresFromBatches([{ sent: 0, failed: 2 }, { sent: 0, failed: 1 }]), 3)
  assert.equal(rules.consecutiveFailuresFromBatches([{ sent: 0, failed: 0 }, { sent: 0, failed: 3 }]), 3)
})

// ---------------------------------------------------------------------------------------------
// Aging badge
// ---------------------------------------------------------------------------------------------

test('aging: open payouts older than 20 hours are flagged, newer or invalid dates are not', () => {
  const twentyHours = 20 * 60 * 60 * 1000
  assert.equal(rules.AUTO_AGING_HOURS, 20)
  assert.equal(rules.isAging(iso(NOW - twentyHours), NOW), true)
  assert.equal(rules.isAging(iso(NOW - twentyHours - 1), NOW), true)
  assert.equal(rules.isAging(iso(NOW - 25 * 60 * 60 * 1000), NOW), true)
  assert.equal(rules.isAging(iso(NOW - twentyHours + 60_000), NOW), false)
  assert.equal(rules.isAging(iso(NOW - 19 * 60 * 60 * 1000), NOW), false)
  assert.equal(rules.isAging(null, NOW), false)
  assert.equal(rules.isAging('not-a-date', NOW), false)
})

test('aging: the admin queue renders the Aging badge from the shared rule', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const queue = readFileSync(path.join(here, '../components/admin/tron/payout-queue.tsx'), 'utf8')
  assert.match(queue, /import \{ isAging \} from '@\/lib\/tron\/payout-automation'/)
  assert.match(queue, /Aging/)
})

// ---------------------------------------------------------------------------------------------
// Manual switch and automatic switch safeguards
// ---------------------------------------------------------------------------------------------

test('mode switch: switching to manual is instant, switching to automatic needs AUTOMATE plus password and TOTP', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const automationRoute = readFileSync(path.join(here, '../app/api/admin/tron/automation/route.ts'), 'utf8')
  assert.match(automationRoute, /requireTronAdminRead/)
  assert.doesNotMatch(automationRoute, /requireTronAdminWrite/, 'switching to manual must not require password or TOTP')
  assert.match(automationRoute, /mode: 'manual', automation_enabled: false/)

  const settingsRoute = readFileSync(path.join(here, '../app/api/admin/tron/settings/route.ts'), 'utf8')
  assert.match(settingsRoute, /confirm_automate !== 'AUTOMATE'/)
  assert.match(settingsRoute, /requireTronAdminWrite/)

  const modeCard = readFileSync(path.join(here, '../components/admin/tron/mode-card.tsx'), 'utf8')
  assert.match(modeCard, /expected: 'AUTOMATE'/)
  assert.match(modeCard, /details: \[balanceLine, \.\.\.limitSummary\]/)
  assert.match(modeCard, /sendAdminJson\('\/api\/admin\/tron\/automation', 'POST'/)
})
