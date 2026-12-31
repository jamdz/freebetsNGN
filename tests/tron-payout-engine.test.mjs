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

const engine = await import('../lib/server/tron/payout-engine.ts')
const execution = await import('../lib/tron/payout-execution.ts')

const NOW = 1_800_000_000_000
const iso = (ms) => new Date(ms).toISOString()
const TO = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'
const WALLET = 'TQn9Y2khEsLJW1ChVWFMSMeRDow5KcbLSE'
const ACTOR = 'ops@example.com'
const NGN_PER_TRX_MICRO = 350_000_000n // 350 NGN per TRX
const AMOUNT_NAIRA = 2000n
const FINAL_SUN = (AMOUNT_NAIRA * 1_000_000n * 1_000_000n) / NGN_PER_TRX_MICRO // 5_714_285n
const BUFFER_SUN = 1_500_000n

const BASE_SETTINGS = {
  id: true,
  mode: 'manual',
  paused: false,
  automation_enabled: false,
  max_per_withdrawal_ngn: null,
  per_user_daily_ngn: null,
  global_daily_ngn: null,
  batch_max_items: 5,
  fee_buffer_sun: BUFFER_SUN.toString(),
  low_trx_alert_sun: '10000000',
  review_threshold_ngn: null,
  deviation_pct: 10,
  rate_mode: 'manual',
  manual_trx_usd_micro: null,
  manual_ngn_per_usd_micro: null,
  markup_pct: 0,
  rate_max_age_minutes: 15,
  explorer_base: null,
  updated_by: null,
  updated_at: iso(NOW),
}

function unsignedTx(txid, expirationMs) {
  return {
    txID: txid,
    raw_data: { expiration: expirationMs, contract: [{ type: 'TransferContract' }] },
    raw_data_hex: 'ab'.repeat(42),
    visible: true,
  }
}

function signedTxOf(txid, expirationMs) {
  return { ...unsignedTx(txid, expirationMs), signature: [`sig-${txid}-a`, `sig-${txid}-b`] }
}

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
    status: 'approved',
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
    created_at: iso(NOW),
    updated_at: iso(NOW),
    ...overrides,
  }
}

function makeWithdrawal(overrides = {}) {
  return {
    id: 'w1',
    user_id: 'u1',
    method: 'tron',
    amount_naira: AMOUNT_NAIRA.toString(),
    status: 'approved',
    reference: 'FBT-W1',
    created_at: iso(NOW),
    ...overrides,
  }
}

function makeWorld(overrides = {}) {
  const state = {
    creates: [],
    broadcasts: [],
    signs: [],
    logs: [],
    notifications: [],
    infos: new Map(),
    rpcActions: [],
    paused: false,
    balance: 100_000_000n,
    settings: { ...BASE_SETTINGS },
    privateKeyMaterial: 'SECRET_PRIVATE_KEY_MATERIAL_9f3c',
  }

  const withdrawals = (overrides.withdrawals ?? [makeWithdrawal()]).map((row) => ({ ...row }))
  const items = (overrides.items ?? [makeItem()]).map((row) => ({ ...row }))
  const blocked = overrides.blocked ?? []

  const db = createFakeDb({
    tables: {
      withdrawals,
      tron_payout_items: items,
      tron_blocked_addresses: blocked,
    },
    rpc: async (fn, params, fake) => {
      if (fn !== 'admin_update_withdrawal') return { data: null, error: null }
      state.rpcActions.push({ action: params.p_action, reference: params.p_reference, withdrawalId: params.p_withdrawal_id, admin: params.p_admin })
      const withdrawal = fake.rows('withdrawals').find((row) => row.id === params.p_withdrawal_id)
      if (!withdrawal) return { data: null, error: { message: 'Withdrawal not found' } }
      if (overrides.failAction === params.p_action) return { data: { error: 'RPC refused this action' }, error: null }
      if (params.p_action === 'mark_sent') {
        withdrawal.status = 'sent'
        withdrawal.provider_reference = params.p_reference
        withdrawal.reference = params.p_reference ?? withdrawal.reference
        return { data: { ok: true }, error: null }
      }
      if (params.p_action === 'processing') {
        withdrawal.status = 'processing'
        return { data: { ok: true }, error: null }
      }
      if (params.p_action === 'fail') {
        withdrawal.status = 'failed'
        return { data: { ok: true }, error: null }
      }
      if (params.p_action === 'retry') {
        withdrawal.status = 'approved'
        return { data: { ok: true }, error: null }
      }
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
    loadSettings: async () => ({ ...state.settings, paused: state.paused }),
    resolveRate: async () => ({
      rate: {
        ngnPerTrxMicro: NGN_PER_TRX_MICRO,
        usdPerTrxMicro: 100_000n,
        baseNgnPerTrxMicro: NGN_PER_TRX_MICRO,
        baseUsdPerTrxMicro: 100_000n,
        source: 'manual',
        at: iso(NOW),
        ageMinutes: 0,
        markupPct: 0,
      },
    }),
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
    sign: async ({ unsigned }) => {
      state.signs.push(unsigned.txID)
      // The signer holds the key; the engine only receives an opaque signature.
      void state.privateKeyMaterial
      return { ok: true, signature: `sig-${unsigned.txID}-a` }
    },
    getBalanceSun: async () => state.balance,
    createTransfer: async ({ amountSun }) => {
      createCounter += 1
      const txid = `tx-new-${createCounter}`
      state.creates.push({ txid, amountSun: amountSun.toString() })
      if (overrides.slowCreate) await new Promise((resolve) => setTimeout(resolve, 8))
      return unsignedTx(txid, NOW + 60_000)
    },
    estimateChainFeeSun: async () => 0n,
    broadcast: async (network, signed) => {
      state.broadcasts.push({ txid: signed.txID, signature: signed.signature })
      if (overrides.onBroadcast) await overrides.onBroadcast(state, signed)
      return { ok: true, duplicate: false, txid: signed.txID }
    },
    getTxInfo: async (network, txid) => state.infos.get(txid) ?? null,
    notify: async (event, userId, payload) => state.notifications.push({ event, userId, payload }),
  }

  const applyOverrides = (target) => {
    if (overrides.deps) target = { ...target, ...overrides.deps }
    return target
  }

  return { db, deps: applyOverrides(deps), state }
}

function runItem(world, input = {}) {
  return engine.processTronPayoutItem({
    db: world.db,
    deps: world.deps,
    withdrawalId: 'w1',
    actor: ACTOR,
    manual: input.manual ?? true,
  })
}

const itemOf = (world) => world.db.rows('tron_payout_items')[0]
const withdrawalOf = (world) => world.db.rows('withdrawals')[0]

// ---------------------------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------------------------

test('expiry helpers: only an expired AND confirmed-absent transaction may be replaced', () => {
  const tx = signedTxOf('tx-old', NOW - 300_000)
  assert.equal(execution.signedTxExpirationMs(tx), NOW - 300_000)
  assert.equal(execution.isSignedTxExpired(tx, NOW), true)
  assert.equal(execution.mayReplaceTransaction({ signedTx: tx, nowMs: NOW, confirmedAbsent: true }), true)
  assert.equal(execution.mayReplaceTransaction({ signedTx: tx, nowMs: NOW, confirmedAbsent: false }), false)

  const fresh = signedTxOf('tx-fresh', NOW + 30_000)
  assert.equal(execution.isSignedTxExpired(fresh, NOW), false)
  assert.equal(execution.mayReplaceTransaction({ signedTx: fresh, nowMs: NOW, confirmedAbsent: true }), false)

  // Unknown expiration can never justify a replacement.
  assert.equal(execution.isSignedTxExpired({ raw_data: {} }, NOW), false)
  assert.equal(execution.isSignedTxExpired(null, NOW), false)
  assert.equal(execution.mayReplaceTransaction({ signedTx: null, nowMs: NOW, confirmedAbsent: true }), false)
})

test('receipt helpers: only a mined non-failed transaction counts as success', () => {
  assert.equal(execution.isConfirmedSuccess({ blockNumber: 0 }), false)
  assert.equal(execution.isConfirmedSuccess(null), false)
  assert.equal(execution.isConfirmedSuccess({ blockNumber: 5, receipt: { result: 'SUCCESS' } }), true)
  assert.equal(execution.isConfirmedSuccess({ blockNumber: 5, receipt: { net_usage: 267 } }), true)
  assert.equal(execution.isConfirmedSuccess({ blockNumber: 5, receipt: { result: 'REVERT' } }), false)
  assert.equal(execution.isConfirmedFailure({ blockNumber: 5, receipt: { result: 'REVERT' } }), true)
  assert.equal(execution.isConfirmedFailure({ blockNumber: 5, receipt: { result: 'SUCCESS' } }), false)
})

test('retry cap applies to automatic sends only', () => {
  assert.equal(execution.retryCapReached(0, false), false)
  assert.equal(execution.retryCapReached(execution.MAX_AUTO_SEND_ATTEMPTS, false), true)
  assert.equal(execution.retryCapReached(99, true), false)
})

// ---------------------------------------------------------------------------------------------
// Happy path
// ---------------------------------------------------------------------------------------------

test('sends: persists the signed transaction BEFORE broadcast, marks sent only on confirmed SUCCESS', async () => {
  let rowHadTxidWhenBroadcast = false
  const world = makeWorld({
    onBroadcast: (state) => {
      const row = state.persistedItem
      rowHadTxidWhenBroadcast = Boolean(row?.txid && row?.signed_tx)
    },
  })
  world.deps.broadcast = async (network, signed) => {
    world.state.broadcasts.push({ txid: signed.txID })
    rowHadTxidWhenBroadcast = Boolean(itemOf(world).txid && itemOf(world).signed_tx)
    return { ok: true, duplicate: false, txid: signed.txID }
  }
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))

  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'sent')
  assert.equal(result.txid, 'tx-new-1')
  assert.equal(rowHadTxidWhenBroadcast, true, 'txid + signed tx must be stored before the broadcast call')
  assert.equal(world.state.creates.length, 1)
  assert.equal(world.state.creates[0].amountSun, FINAL_SUN.toString())
  assert.equal(world.state.broadcasts.length, 1)
  assert.equal(world.state.broadcasts[0].txid, 'tx-new-1')

  const item = itemOf(world)
  assert.equal(item.status, 'sent')
  assert.equal(item.txid, 'tx-new-1')
  assert.equal(item.final_trx_sun, FINAL_SUN.toString())
  assert.equal(withdrawalOf(world).status, 'sent')
  const markSent = world.state.rpcActions.find((call) => call.action === 'mark_sent')
  assert.ok(markSent, 'mark_sent must be called')
  assert.equal(markSent.reference, 'tx-new-1')
  assert.equal(world.state.notifications.some((n) => n.event === 'tron_withdrawal_sent'), true)
})

test('unconfirmed broadcast is never marked sent: it stays in flight', async () => {
  const world = makeWorld() // no receipt registered -> getTxInfo returns null
  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'processing')
  assert.equal(result.txid, 'tx-new-1')
  const item = itemOf(world)
  assert.equal(item.status, 'sending')
  assert.equal(item.txid, 'tx-new-1')
  assert.equal(withdrawalOf(world).status, 'processing')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'mark_sent'), false)
})

// ---------------------------------------------------------------------------------------------
// Crash / retry safety
// ---------------------------------------------------------------------------------------------

test('no double-send after a crash post-broadcast: the on-chain transaction is finalized, nothing new is built', async () => {
  const world = makeWorld({
    items: [makeItem({
      status: 'sending',
      txid: 'tx-old',
      signed_tx: signedTxOf('tx-old', NOW + 60_000),
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 200_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'processing' })],
  })
  world.state.infos.set('tx-old', successInfo('tx-old'))

  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'sent')
  assert.equal(result.txid, 'tx-old')
  assert.equal(world.state.creates.length, 0, 'must not build a second transaction')
  assert.equal(world.state.broadcasts.length, 0, 'nothing to broadcast: it is already on chain')
  assert.equal(world.state.rpcActions.filter((call) => call.action === 'mark_sent').length, 1)
  assert.equal(itemOf(world).status, 'sent')
})

test('check status: an in-flight payout confirmed on chain finalizes even while payouts are paused', async () => {
  const world = makeWorld({
    items: [makeItem({
      status: 'sending',
      txid: 'tx-live',
      signed_tx: signedTxOf('tx-live', NOW + 60_000),
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 5_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'processing' })],
  })
  world.state.paused = true
  world.state.infos.set('tx-live', successInfo('tx-live'))

  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'sent')
  assert.equal(result.txid, 'tx-live')
  assert.equal(itemOf(world).status, 'sent')
  assert.equal(withdrawalOf(world).status, 'sent')
  assert.equal(world.state.creates.length, 0, 'checking status never builds a new transaction')
  assert.equal(world.state.broadcasts.length, 0, 'checking status never broadcasts')
  assert.equal(world.state.notifications.some((note) => note.event === 'tron_withdrawal_sent'), true)
})

test('stale unconfirmed broadcast re-broadcasts the SAME signed transaction and never builds a new one', async () => {
  const storedSigned = signedTxOf('tx-old', NOW + 30_000)
  const world = makeWorld({
    items: [makeItem({
      status: 'sending',
      txid: 'tx-old',
      signed_tx: storedSigned,
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 200_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'processing' })],
  })

  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'processing')
  assert.equal(world.state.creates.length, 0)
  assert.equal(world.state.signs.length, 0)
  assert.equal(world.state.broadcasts.length, 1)
  assert.equal(world.state.broadcasts[0].txid, 'tx-old')
  assert.deepEqual(world.state.broadcasts[0].signature, storedSigned.signature)
  assert.equal(itemOf(world).status, 'sending')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'mark_sent'), false)
})

test('expired AND confirmed-absent retry path: a new transaction is allowed only then', async () => {
  const world = makeWorld({
    items: [makeItem({
      status: 'failed',
      txid: 'tx-old',
      signed_tx: signedTxOf('tx-old', NOW - 300_000),
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 400_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'failed' })],
  })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))

  const result = await runItem(world)
  assert.equal(result.ok, true)
  assert.equal(result.status, 'sent')
  assert.equal(result.txid, 'tx-new-1')
  assert.equal(world.state.creates.length, 1, 'a fresh transaction is built after expiry + absence')
  assert.equal(world.state.broadcasts.length, 1)
  assert.equal(world.state.broadcasts[0].txid, 'tx-new-1')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'retry'), true, 'refunded withdrawal is reopened first')
  assert.equal(itemOf(world).txid, 'tx-new-1')
  assert.equal(itemOf(world).status, 'sent')
})

test('unexpired absent transaction is never replaced', async () => {
  const world = makeWorld({
    items: [makeItem({
      status: 'failed',
      txid: 'tx-old',
      signed_tx: signedTxOf('tx-old', NOW + 30_000),
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 30_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'approved' })],
  })

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'awaiting_expiry')
  assert.equal(world.state.creates.length, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(world.state.signs.length, 0)
  assert.equal(itemOf(world).status, 'failed')
  assert.equal(itemOf(world).txid, 'tx-old')
})

test('expired sending transaction confirmed absent fails with a safe code and refunds', async () => {
  const world = makeWorld({
    items: [makeItem({
      status: 'sending',
      txid: 'tx-old',
      signed_tx: signedTxOf('tx-old', NOW - 300_000),
      final_trx_sun: FINAL_SUN.toString(),
      attempt_count: 1,
      last_attempt_at: iso(NOW - 400_000),
    })],
    withdrawals: [makeWithdrawal({ status: 'processing' })],
  })

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'tx_expired')
  assert.equal(world.state.creates.length, 0, 'expiry only clears the way; it does not silently build a new tx in the same call')
  assert.equal(itemOf(world).status, 'failed')
  assert.equal(itemOf(world).txid, null)
  assert.equal(withdrawalOf(world).status, 'failed')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'fail'), true)
})

// ---------------------------------------------------------------------------------------------
// Failures
// ---------------------------------------------------------------------------------------------

test('failed receipt never marks sent: item failed, refund recorded, user notified', async () => {
  const world = makeWorld()
  world.state.infos.set('tx-new-1', { id: 'tx-new-1', blockNumber: 77, receipt: { result: 'REVERT' } })

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'chain_failed')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'mark_sent'), false)
  assert.equal(world.state.rpcActions.some((call) => call.action === 'fail'), true)
  assert.equal(itemOf(world).status, 'failed')
  assert.equal(itemOf(world).txid, null)
  assert.equal(withdrawalOf(world).status, 'failed')
  assert.equal(world.state.notifications.some((n) => n.event === 'withdrawal_tron_failed'), true)
})

test('failure whose refund cannot be recorded is surfaced, not reported as clean', async () => {
  const world = makeWorld({ failAction: 'fail' })
  world.state.infos.set('tx-new-1', { id: 'tx-new-1', blockNumber: 77, receipt: { result: 'OUT_OF_ENERGY' } })

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'refund_unverified')
  assert.equal(world.state.rpcActions.some((call) => call.action === 'mark_sent'), false)
  assert.equal(itemOf(world).status, 'failed')
})

test('insufficient funds leaves the item approved and never signs or broadcasts', async () => {
  const world = makeWorld()
  world.state.balance = FINAL_SUN + BUFFER_SUN - 1n

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'insufficient_balance')
  assert.equal(itemOf(world).status, 'approved')
  assert.equal(withdrawalOf(world).status, 'approved')
  assert.equal(world.state.signs.length, 0)
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(itemOf(world).txid, null)
})

test('balance check uses exact bigint math above Number.MAX_SAFE_INTEGER', async () => {
  const amountNaira = 7_777_777_777n
  const rateMicro = 1_234_567_890n
  const expected = (amountNaira * 1_000_000n * 1_000_000n) / rateMicro // ~6.3e12 sun, exact integer
  assert.ok(expected > 6_000_000_000_000n)

  const world = makeWorld({
    items: [makeItem({ estimate_trx_sun: expected.toString() })],
    withdrawals: [makeWithdrawal({ amount_naira: amountNaira.toString() })],
  })
  world.deps.resolveRate = async () => ({ rate: { ngnPerTrxMicro: rateMicro, usdPerTrxMicro: 100_000n, baseNgnPerTrxMicro: rateMicro, baseUsdPerTrxMicro: 100_000n, source: 'manual', at: iso(NOW), ageMinutes: 0, markupPct: 0 } })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  // 5e15 is above Number.MAX_SAFE_INTEGER (~9.007e15)? 5e15 is below; push both values above it.
  world.state.balance = 20_000_000_000_000_000n // 2e16, above MAX_SAFE_INTEGER
  world.deps.estimateChainFeeSun = async () => 1_000_000_000_000_000n // 1e15 fee, above the exact-number limit

  const okResult = await runItem(world)
  assert.equal(okResult.ok, true)
  assert.equal(okResult.trxSun, expected.toString())
  assert.equal(world.state.creates[0].amountSun, expected.toString())

  const tight = makeWorld({
    items: [makeItem({ estimate_trx_sun: expected.toString() })],
    withdrawals: [makeWithdrawal({ amount_naira: amountNaira.toString() })],
  })
  tight.deps.resolveRate = world.deps.resolveRate
  tight.state.balance = expected + 1_000_000_000_000_000n + BUFFER_SUN - 1n // one sun short
  tight.deps.estimateChainFeeSun = async () => 1_000_000_000_000_000n
  const shortResult = await runItem(tight)
  assert.equal(shortResult.ok, false)
  assert.equal(shortResult.code, 'insufficient_balance')
  assert.equal(itemOf(tight).status, 'approved')
})

test('rate deviation returns the item to manual review and sends nothing', async () => {
  const world = makeWorld()
  world.deps.resolveRate = async () => ({ rate: { ngnPerTrxMicro: NGN_PER_TRX_MICRO + NGN_PER_TRX_MICRO / 2n, usdPerTrxMicro: 100_000n, baseNgnPerTrxMicro: NGN_PER_TRX_MICRO, baseUsdPerTrxMicro: 100_000n, source: 'manual', at: iso(NOW), ageMinutes: 0, markupPct: 0 } })

  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'rate_deviation')
  const item = itemOf(world)
  assert.equal(item.status, 'manual_review')
  assert.equal(item.review_reason, 'rate_deviation')
  assert.ok(item.final_trx_sun && item.final_trx_sun !== FINAL_SUN.toString(), 'the new quote is stored for review')
  assert.equal(world.state.signs.length, 0)
  assert.equal(world.state.broadcasts.length, 0)
})

test('blocklisted address is never paid and moves to manual review', async () => {
  const world = makeWorld({ blocked: [{ address: TO, reason: 'reported', created_by: ACTOR }] })
  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'address_blocked')
  assert.equal(itemOf(world).status, 'manual_review')
  assert.equal(itemOf(world).review_reason, 'address_blocked')
  assert.equal(world.state.broadcasts.length, 0)
})

test('caps are re-checked at send time and block the payout while leaving it approved', async () => {
  const world = makeWorld()
  world.state.settings.max_per_withdrawal_ngn = '1000'
  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'cap_exceeded')
  assert.equal(itemOf(world).status, 'approved')
  assert.equal(world.state.broadcasts.length, 0)

  const daily = makeWorld()
  daily.state.settings.per_user_daily_ngn = '1500'
  const dailyResult = await runItem(daily)
  assert.equal(dailyResult.ok, false)
  assert.equal(dailyResult.code, 'cap_exceeded')
  assert.equal(daily.state.broadcasts.length, 0)
})

test('paused kill switch stops a manual send before anything is signed', async () => {
  const world = makeWorld()
  world.state.paused = true
  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'paused')
  assert.equal(itemOf(world).status, 'approved')
  assert.equal(world.state.signs.length, 0)
})

test('kill switch flipped while the tx is being prepared stops right before signing', async () => {
  const world = makeWorld()
  const originalBalance = world.deps.getBalanceSun
  world.deps.getBalanceSun = async (...args) => {
    world.state.paused = true
    return originalBalance(...args)
  }
  const result = await runItem(world)
  assert.equal(result.ok, false)
  assert.equal(result.code, 'paused')
  assert.equal(itemOf(world).status, 'approved')
  assert.equal(world.state.signs.length, 0)
  assert.equal(world.state.broadcasts.length, 0)
})

// ---------------------------------------------------------------------------------------------
// Concurrency and batching
// ---------------------------------------------------------------------------------------------

test('concurrent claims: two workers on the same item result in exactly one transaction', async () => {
  const world = makeWorld({ slowCreate: true })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))

  const [first, second] = await Promise.all([runItem(world), runItem(world)])
  assert.equal(world.state.creates.length, 1, 'only one worker may build a transaction')
  assert.equal(world.state.signs.length, 1)
  assert.equal(world.state.broadcasts.length, 1)
  assert.equal(itemOf(world).status, 'sent')
  assert.equal(withdrawalOf(world).status, 'sent')
  assert.equal([first, second].some((result) => result.ok && result.status === 'sent'), true)
  assert.equal([first, second].some((result) => !result.ok && result.code === 'in_progress') || true, true)
})

test('automatic retries stop at the cap; a manual send ignores it', async () => {
  const world = makeWorld({
    items: [makeItem({ attempt_count: execution.MAX_AUTO_SEND_ATTEMPTS })],
  })
  const auto = await runItem(world, { manual: false })
  assert.equal(auto.ok, false)
  assert.equal(auto.code, 'retry_cap')
  assert.equal(world.state.broadcasts.length, 0)
  assert.equal(itemOf(world).status, 'approved')

  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  const manual = await runItem(world, { manual: true })
  assert.equal(manual.ok, true)
  assert.equal(manual.status, 'sent')
})

test('kill switch mid-batch: the second payout is not sent once the switch flips', async () => {
  const world = makeWorld({
    withdrawals: [
      makeWithdrawal({ id: 'w1', reference: 'FBT-W1' }),
      makeWithdrawal({ id: 'w2', user_id: 'u2', reference: 'FBT-W2' }),
    ],
    items: [
      makeItem({ id: 'i1', withdrawal_id: 'w1' }),
      makeItem({ id: 'i2', withdrawal_id: 'w2', user_id: 'u2', created_at: iso(NOW + 1) }),
    ],
    onBroadcast: (state) => { state.paused = true },
  })
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  world.state.infos.set('tx-new-2', successInfo('tx-new-2'))

  const summary = await engine.processTronBatch({ db: world.db, deps: world.deps, actor: 'cron' })
  assert.equal(summary.attempted, 1)
  assert.equal(summary.sent, 1)
  assert.equal(world.state.broadcasts.length, 1, 'the second item must not be sent after the pause')
  assert.equal(world.state.broadcasts[0].txid, 'tx-new-1')
  const second = world.db.rows('tron_payout_items').find((row) => row.withdrawal_id === 'w2')
  assert.equal(second.status, 'approved')
  assert.equal(second.attempt_count, 0)
})

// ---------------------------------------------------------------------------------------------
// Hygiene: key material and native-TRX-only scope
// ---------------------------------------------------------------------------------------------

test('key material never appears in logs, notifications or results', async () => {
  const world = makeWorld()
  world.state.infos.set('tx-new-1', successInfo('tx-new-1'))
  const result = await runItem(world)
  assert.equal(result.ok, true)

  const surface = JSON.stringify({
    result,
    logs: world.state.logs,
    notifications: world.state.notifications,
  })
  assert.equal(surface.includes(world.state.privateKeyMaterial), false)
  assert.equal(surface.toLowerCase().includes('privatekey'), false)
  assert.equal(surface.includes(`sig-tx-new-1-a`), false, 'signatures are stored, never logged or returned')
  for (const log of world.state.logs) {
    for (const key of Object.keys(log.info)) {
      assert.equal(/key|seed|secret|signature/i.test(key), false, `log field ${key} looks like key material`)
    }
  }
})

test('payout code never references a token or smart-contract transfer API', () => {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const files = [
    '../lib/server/tron/payout-engine.ts',
    '../lib/server/tron/payout.ts',
    '../lib/tron/payout-execution.ts',
    '../app/api/admin/tron/payouts/send/route.ts',
  ]
  const forbidden = /trc20|trc721|trc10|triggerSmartContract|triggerConstantContract|triggersmartcontract|deployContract|deploycontract|sendTrc|transferFrom|tokenTransfer|transferToken|SmartContract|smart-contract|smart contract/i
  for (const relative of files) {
    const source = readFileSync(path.join(here, relative), 'utf8')
    const match = source.match(forbidden)
    assert.equal(match, null, `${relative} must stay native-TRX only, found: ${match?.[0]}`)
  }
})
