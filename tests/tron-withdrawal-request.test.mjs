import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test from 'node:test'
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

const requests = await import('../lib/server/tron/requests.ts')
const rules = await import('../lib/tron/payout-rules.ts')
const amount = await import('../lib/tron/amount.ts')

const VALID = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'
const WALLET = 'TJRyWwFs9wTFGZg3JbrVriFbNfCug5tDeC'
const NOW = new Date('2026-12-30T12:00:00.000Z')
const USER = 'user-1'

// TRON node stub: isTronContractAddress calls /wallet/getcontract.
const originalFetch = globalThis.fetch
let contractAddresses = new Set()
globalThis.fetch = async (url, options) => {
  if (String(url).endsWith('/wallet/getcontract')) {
    const body = JSON.parse(options.body)
    return { ok: true, status: 200, json: async () => (contractAddresses.has(body.value) ? { contract_address: '4100' } : {}) }
  }
  throw new Error(`Unexpected fetch in tests: ${url}`)
}
test.after(() => { globalThis.fetch = originalFetch })

function settingsRow(overrides = {}) {
  return {
    id: true,
    mode: 'manual',
    paused: false,
    automation_enabled: false,
    max_per_withdrawal_ngn: null,
    per_user_daily_ngn: null,
    global_daily_ngn: null,
    batch_max_items: 5,
    fee_buffer_sun: 1500000,
    low_trx_alert_sun: 10000000,
    review_threshold_ngn: null,
    deviation_pct: '10',
    rate_mode: 'manual',
    manual_trx_usd_micro: 300000,
    manual_ngn_per_usd_micro: 1_500_000_000,
    markup_pct: '0',
    rate_max_age_minutes: 15,
    explorer_base: null,
    updated_at: '2026-12-30T00:00:00.000Z',
    ...overrides,
  }
}

function walletRow(overrides = {}) {
  return {
    id: true,
    address: WALLET,
    key_ciphertext: 'encrypted-key',
    key_version: 1,
    fingerprint: 'fingerprint',
    network: 'nile',
    ...overrides,
  }
}

function harness({ settings, wallet, withdrawals, items, blocked, contracts } = {}) {
  contractAddresses = new Set(contracts ?? [])
  const notifications = []
  const db = createFakeDb({
    tables: {
      tron_payout_settings: [settingsRow(settings ?? {})],
      tron_payout_wallet: wallet === null ? [] : [walletRow(wallet ?? {})],
      tron_blocked_addresses: blocked ?? [],
      tron_payout_items: items ?? [],
      withdrawals: withdrawals ?? [],
    },
    rpc: async (fn, params, fake) => {
      if (fn !== 'create_withdrawal') return { data: null, error: null }
      const existing = fake.rows('withdrawals').find((row) => row.user_id === params.p_user_id && row.idempotency_key === params.p_idempotency_key)
      if (existing) return { data: { id: existing.id, reference: existing.reference, status: existing.status, idempotent: true }, error: null }
      const id = `wd-${fake.rows('withdrawals').length + 1}`
      const reference = `FBT-${id.toUpperCase()}`
      fake.rows('withdrawals').push({
        id, reference, user_id: params.p_user_id, method: params.p_method, amount_naira: params.p_amount,
        status: 'pending', idempotency_key: params.p_idempotency_key, created_at: NOW.toISOString(),
      })
      fake.rows('tron_payout_items').push({
        id: `item-${id}`, withdrawal_id: id, user_id: params.p_user_id, network: 'nile',
        address: params.p_account_number, is_new_address: true, status: 'awaiting_approval',
        estimate_trx_sun: 0, created_at: NOW.toISOString(),
      })
      return { data: { id, reference, status: 'pending', fee: 0 }, error: null }
    },
  })
  const notify = async (event, userId, payload) => { notifications.push({ event, userId, payload }) }
  const request = (input, key = 'idem-key-1') => requests.requestTronWithdrawal({
    db, userId: USER, idempotencyKey: key, input, notify, now: NOW,
  })
  return { db, notifications, request }
}

function tronInput(overrides = {}) {
  return { method: 'tron', amount_ngn: 2000, address: VALID, confirmed_native_trx: true, ...overrides }
}

function createRpcCalls(db) {
  return db.calls.rpc.filter((call) => call.fn === 'create_withdrawal')
}

test('requires Idempotency-Key, whole-naira amount, address and the native-TRX confirmation', async () => {
  const { db, notifications, request } = harness()

  const noKey = await request(tronInput(), '')
  assert.equal(noKey.ok, false)
  assert.equal(noKey.status, 400)
  assert.match(noKey.error, /Idempotency-Key/)

  const noConfirm = await request(tronInput({ confirmed_native_trx: false }))
  assert.equal(noConfirm.ok, false)
  assert.equal(noConfirm.status, 400)
  assert.match(noConfirm.error, /native TRX/i)

  const fractional = await request(tronInput({ amount_ngn: 2000.5 }))
  assert.equal(fractional.ok, false)
  assert.equal(fractional.status, 400)
  assert.match(fractional.error, /whole-naira/i)

  const negative = await request(tronInput({ amount_ngn: -50 }))
  assert.equal(negative.ok, false)

  const wrongPrefix = await request(tronInput({ address: '417e5f4552091a69125d5dfcb7b8c2659029395bdf' }))
  assert.equal(wrongPrefix.ok, false)
  assert.equal(wrongPrefix.status, 400)

  assert.equal(createRpcCalls(db).length, 0)
  assert.equal(notifications.length, 0)
})

test('quotes with integer maths, stores the rate used and flags/emails a new address', async () => {
  // 0.30 USD/TRX × ₦1,500/USD = ₦5,000/TRX base, +1.50% markup = ₦5,075/TRX
  const { db, notifications, request } = harness({ settings: { markup_pct: '1.50' } })
  assert.equal(amount.formatTrx(amount.quoteSunForNaira(2000n, 5_075_000_000n)), '0.394088', 'floor, never rounds up')

  const result = await request(tronInput())
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.equal(result.status, 201)
  assert.equal(result.body.method, 'tron')
  assert.equal(result.body.tron.estimate_trx_sun, '394088')
  assert.equal(result.body.tron.ngn_per_trx_micro, 5_075_000_000)
  assert.equal(result.body.tron.is_new_address, true)
  assert.equal(result.body.tron.review_required, true)

  const item = db.rows('tron_payout_items').find((row) => row.withdrawal_id === result.body.id)
  assert.equal(item.status, 'awaiting_approval')
  assert.equal(item.estimate_trx_sun, '394088')
  assert.equal(item.quote_ngn_per_trx_micro, 5_075_000_000)
  assert.equal(item.quote_usd_per_trx_micro, 304_500)
  assert.equal(item.quote_rate_source, 'manual')
  assert.equal(item.quote_rate_at, '2026-12-30T00:00:00.000Z')
  assert.equal(item.is_new_address, true)
  assert.equal(item.network, 'nile')

  const calls = createRpcCalls(db)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].params.p_method, 'tron')
  assert.equal(calls[0].params.p_amount, 2000)
  assert.equal(calls[0].params.p_account_number, VALID)
  assert.equal(calls[0].params.p_idempotency_key, 'idem-key-1')
  assert.equal(calls[0].params.p_name_match, false)

  assert.deepEqual(notifications.map((n) => n.event), ['withdrawal_tron_new_address'])
  assert.equal(notifications[0].userId, USER)
  assert.equal(notifications[0].payload.reference, result.body.reference)
})

test('address is only "new" until a payout to it was actually sent for this user', async () => {
  const known = harness({ items: [{ withdrawal_id: 'old-1', user_id: USER, address: VALID, status: 'sent' }] })
  const sent = await known.request(tronInput())
  assert.equal(sent.ok, true)
  assert.equal(sent.body.tron.is_new_address, false)
  assert.equal(known.notifications.length, 0)
  const sentItem = known.db.rows('tron_payout_items').find((row) => row.withdrawal_id === sent.body.id)
  assert.equal(sentItem.is_new_address, false)

  for (const status of ['awaiting_approval', 'approved', 'cancelled', 'failed']) {
    const h = harness({ items: [{ withdrawal_id: 'old-2', user_id: USER, address: VALID, status }] })
    const res = await h.request(tronInput())
    assert.equal(res.body.tron.is_new_address, true, `${status} item must not mark the address as known`)
    assert.equal(h.notifications.length, 1)
  }

  // A sent item belonging to another user does not make the address known for this user.
  const otherUser = harness({ items: [{ withdrawal_id: 'old-3', user_id: 'someone-else', address: VALID, status: 'sent' }] })
  const otherRes = await otherUser.request(tronInput())
  assert.equal(otherRes.body.tron.is_new_address, true)
})

test('Idempotency-Key replay returns the same withdrawal and repeats no side effects', async () => {
  const { db, notifications, request } = harness()
  const first = await request(tronInput(), 'same-key')
  const second = await request(tronInput(), 'same-key')

  assert.equal(first.ok, true)
  assert.equal(second.ok, true)
  assert.equal(second.body.id, first.body.id)
  assert.equal(second.body.idempotent, true)
  assert.equal(second.body.tron.estimate_trx_sun, first.body.tron.estimate_trx_sun)
  assert.equal(second.body.tron.estimate_trx_sun, '400000')

  assert.equal(createRpcCalls(db).length, 2, 'the RPC is called again and itself resolves the idempotent replay')
  assert.equal(db.rows('withdrawals').length, 1)
  assert.equal(db.rows('tron_payout_items').length, 1)
  assert.equal(notifications.length, 1, 'the new-address email is queued only once')
  const quoteUpdates = db.calls.updates.filter((u) => u.table === 'tron_payout_items' && u.patch.estimate_trx_sun)
  assert.equal(quoteUpdates.length, 1)
})

test('caps: per withdrawal, per user daily and global daily', async () => {
  const perWithdrawal = harness({ settings: { max_per_withdrawal_ngn: 5000 } })
  const tooBig = await perWithdrawal.request(tronInput({ amount_ngn: 6000 }))
  assert.equal(tooBig.ok, false)
  assert.equal(tooBig.status, 400)
  assert.equal(tooBig.code, 'per_withdrawal')
  assert.equal(createRpcCalls(perWithdrawal.db).length, 0)
  assert.equal((await perWithdrawal.request(tronInput({ amount_ngn: 5000 }))).ok, true, 'exactly the cap is allowed')

  const userDaily = harness({
    settings: { per_user_daily_ngn: 10000 },
    withdrawals: [{ id: 'today', user_id: USER, method: 'tron', amount_naira: 8000, status: 'pending', created_at: '2026-12-30T08:00:00.000Z' }],
  })
  const overUser = await userDaily.request(tronInput({ amount_ngn: 3000 }))
  assert.equal(overUser.ok, false)
  assert.equal(overUser.code, 'per_user_daily')
  assert.equal(createRpcCalls(userDaily.db).length, 0)
  assert.equal((await userDaily.request(tronInput({ amount_ngn: 2000 }))).ok, true, 'reaching the cap exactly is allowed')

  const rejectedIgnored = harness({
    settings: { per_user_daily_ngn: 10000 },
    withdrawals: [{ id: 'rej', user_id: USER, method: 'tron', amount_naira: 9000, status: 'rejected', created_at: '2026-12-30T08:00:00.000Z' }],
  })
  assert.equal((await rejectedIgnored.request(tronInput({ amount_ngn: 2000 }))).ok, true, 'rejected requests do not count')

  const yesterdayIgnored = harness({
    settings: { per_user_daily_ngn: 10000 },
    withdrawals: [{ id: 'old', user_id: USER, method: 'tron', amount_naira: 9000, status: 'pending', created_at: '2026-12-29T10:00:00.000Z' }],
  })
  assert.equal((await yesterdayIgnored.request(tronInput({ amount_ngn: 2000 }))).ok, true, 'only the current Africa/Lagos day counts')

  const globalDaily = harness({
    settings: { global_daily_ngn: 15000 },
    withdrawals: [{ id: 'other', user_id: 'user-2', method: 'tron', amount_naira: 14000, status: 'pending', created_at: '2026-12-30T08:00:00.000Z' }],
  })
  const overGlobal = await globalDaily.request(tronInput({ amount_ngn: 2000 }))
  assert.equal(overGlobal.ok, false)
  assert.equal(overGlobal.code, 'global_daily')
  assert.equal((await globalDaily.request(tronInput({ amount_ngn: 1000 }))).ok, true)
})

test('paused payouts and a missing payout wallet block new requests before the RPC', async () => {
  const paused = harness({ settings: { paused: true } })
  const pausedResult = await paused.request(tronInput())
  assert.equal(pausedResult.ok, false)
  assert.equal(pausedResult.status, 503)
  assert.match(pausedResult.error, /paused/i)
  assert.equal(createRpcCalls(paused.db).length, 0)

  const noWallet = harness({ wallet: null })
  const noWalletResult = await noWallet.request(tronInput())
  assert.equal(noWalletResult.ok, false)
  assert.equal(noWalletResult.status, 503)
  assert.equal(createRpcCalls(noWallet.db).length, 0)
})

test('address matrix through the request API: payout wallet, blocklisted and contract addresses', async () => {
  const walletItself = await harness().request(tronInput({ address: WALLET }))
  assert.equal(walletItself.ok, false)
  assert.equal(walletItself.status, 400)
  assert.equal(walletItself.code, 'payout_wallet')

  const blocklisted = await harness({ blocked: [{ address: VALID, reason: 'fraud' }] }).request(tronInput())
  assert.equal(blocklisted.ok, false)
  assert.equal(blocklisted.code, 'blocklisted')

  const contractHarness = harness({ contracts: [VALID] })
  const contract = await contractHarness.request(tronInput())
  assert.equal(contract.ok, false)
  assert.equal(contract.status, 400)
  assert.equal(contract.code, 'contract')
  assert.equal(createRpcCalls(contractHarness.db).length, 0)

  const zero = await harness().request(tronInput({ address: 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb' }))
  assert.equal(zero.ok, false)
  assert.equal(zero.status, 400)
})

test('payout rules: Lagos day boundary and new-account flag', () => {
  assert.equal(rules.lagosDayStartIso(new Date('2026-12-30T12:00:00.000Z')), '2026-12-29T23:00:00.000Z')
  assert.equal(rules.lagosDayStartIso(new Date('2026-12-30T23:30:00.000Z')), '2026-12-30T23:00:00.000Z')
  assert.equal(rules.isNewTronAccount('2026-12-28T12:00:00.000Z', NOW), true)
  assert.equal(rules.isNewTronAccount('2026-12-20T12:00:00.000Z', NOW), false)
  assert.equal(rules.isNewTronAccount(null, NOW), false)
})

test('TRX queue email events are registered and have seeded templates', async () => {
  const events = ['tron_withdrawal_approved', 'tron_withdrawal_rejected', 'tron_withdrawal_sent']
  const notificationsSource = await readFile(new URL('../lib/notifications.ts', import.meta.url), 'utf8')
  const migration = await readFile(new URL('../supabase/migrations/20261232000000_tron_manual_queue_emails.sql', import.meta.url), 'utf8')
  for (const event of events) {
    assert.match(notificationsSource, new RegExp(`'${event}'`), `${event} must be in NOTIFICATION_EVENTS`)
    assert.match(migration, new RegExp(`\\('${event}', 'email'`), `${event} must have a seeded email template`)
  }
})
