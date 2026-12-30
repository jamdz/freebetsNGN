import assert from 'node:assert/strict'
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

const queue = await import('../lib/server/tron/queue.ts')

const ADDRESS = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'
const ACTOR = 'ops@example.com'

function makeQueue(overrides = {}) {
  const state = { approveCalls: [], rejectCalls: [], refunds: 0, balances: {}, failAction: overrides.failAction ?? null }
  const withdrawals = overrides.withdrawals ?? [
    { id: 'w1', user_id: 'u1', method: 'tron', status: 'pending', amount_naira: 2000, reference: 'FBT-W1' },
    { id: 'w2', user_id: 'u2', method: 'tron', status: 'pending', amount_naira: 3000, reference: 'FBT-W2' },
    { id: 'w3', user_id: 'u3', method: 'tron', status: 'pending', amount_naira: 4000, reference: 'FBT-W3' },
    { id: 'w-sent', user_id: 'u4', method: 'tron', status: 'sent', amount_naira: 5000, reference: 'FBT-WS' },
  ]
  const items = overrides.items ?? [
    { withdrawal_id: 'w1', user_id: 'u1', status: 'awaiting_approval', address: ADDRESS, is_new_address: true, estimate_trx_sun: '394088' },
    { withdrawal_id: 'w2', user_id: 'u2', status: 'awaiting_approval', address: ADDRESS, is_new_address: false, estimate_trx_sun: '591132' },
    { withdrawal_id: 'w3', user_id: 'u3', status: 'awaiting_approval', address: ADDRESS, is_new_address: true, estimate_trx_sun: '788176' },
    { withdrawal_id: 'w-sent', user_id: 'u4', status: 'sent', address: ADDRESS, is_new_address: false, estimate_trx_sun: '985220' },
  ]
  const db = createFakeDb({
    tables: {
      withdrawals: withdrawals.map((row) => ({ ...row })),
      tron_payout_items: items.map((row) => ({ ...row })),
      tron_blocked_addresses: [],
    },
    rpc: async (fn, params, fake) => {
      if (fn !== 'admin_update_withdrawal') return { data: null, error: null }
      if (state.failAction === params.p_action) return { data: { error: 'RPC refused this action' }, error: null }
      const withdrawal = fake.rows('withdrawals').find((row) => row.id === params.p_withdrawal_id)
      if (!withdrawal) return { data: null, error: { message: 'Withdrawal not found' } }
      if (params.p_action === 'approve') {
        state.approveCalls.push(params)
        if (withdrawal.status === 'approved' || withdrawal.status === 'sent') return { data: { error: 'Already approved' }, error: null }
        withdrawal.status = 'approved'
        return { data: { ok: true }, error: null }
      }
      if (params.p_action === 'reject') {
        state.rejectCalls.push(params)
        if (withdrawal.status === 'rejected') return { data: { error: 'Already rejected' }, error: null }
        if (withdrawal.status === 'sent') return { data: { error: 'Already sent' }, error: null }
        withdrawal.status = 'rejected'
        withdrawal.reject_reason = params.p_reason
        // The live RPC refunds the debited amount once when the withdrawal moves to rejected.
        state.refunds += 1
        state.balances[withdrawal.user_id] = (state.balances[withdrawal.user_id] ?? 0) + Number(withdrawal.amount_naira)
        return { data: { ok: true }, error: null }
      }
      return { data: { error: 'Unsupported action' }, error: null }
    },
  })
  const item = (id) => db.rows('tron_payout_items').find((row) => row.withdrawal_id === id)
  const withdrawal = (id) => db.rows('withdrawals').find((row) => row.id === id)
  return { db, state, item, withdrawal }
}

test('approve sets status to approved only and cannot approve the same payout twice', async () => {
  const { db, state, item, withdrawal } = makeQueue()

  const first = await queue.approveTronPayout(db, 'w1', ACTOR)
  assert.equal(first.ok, true)
  assert.equal(first.data.address, ADDRESS)
  assert.equal(first.data.amountNaira, 2000)
  assert.equal(first.data.trxSun, '394088')
  assert.equal(item('w1').status, 'approved')
  assert.equal(withdrawal('w1').status, 'approved')
  assert.equal(state.approveCalls.length, 1)
  assert.equal(state.approveCalls[0].p_withdrawal_id, 'w1')
  assert.equal(state.approveCalls[0].p_admin, ACTOR)

  const second = await queue.approveTronPayout(db, 'w1', ACTOR)
  assert.equal(second.ok, false)
  assert.equal(second.status, 409)
  assert.equal(second.code, 'already_approved')
  assert.equal(state.approveCalls.length, 1, 'the RPC must not run a second time')
})

test('two admins approving the same payout at once: exactly one succeeds', async () => {
  const { db, state, item, withdrawal } = makeQueue()
  const results = await Promise.all([
    queue.approveTronPayout(db, 'w1', 'admin-a@example.com'),
    queue.approveTronPayout(db, 'w1', 'admin-b@example.com'),
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(results.filter((r) => !r.ok).length, 1)
  assert.equal(results.find((r) => !r.ok).status, 409)
  assert.equal(state.approveCalls.length, 1)
  assert.equal(item('w1').status, 'approved')
  assert.equal(withdrawal('w1').status, 'approved')
})

test('approve reverts the item when the withdrawal RPC refuses the change', async () => {
  const { db, item, withdrawal } = makeQueue({ failAction: 'approve' })
  const result = await queue.approveTronPayout(db, 'w1', ACTOR)
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)
  assert.equal(item('w1').status, 'awaiting_approval')
  assert.equal(withdrawal('w1').status, 'pending')
})

test('reject requires a reason, refunds once through the existing RPC and cannot run twice', async () => {
  const { db, state, item, withdrawal } = makeQueue()

  const noReason = await queue.rejectTronPayout(db, 'w1', '  ', ACTOR)
  assert.equal(noReason.ok, false)
  assert.equal(noReason.status, 400)
  assert.equal(state.rejectCalls.length, 0)
  assert.equal(item('w1').status, 'awaiting_approval')

  const first = await queue.rejectTronPayout(db, 'w1', 'Wrong network address', ACTOR)
  assert.equal(first.ok, true)
  assert.equal(first.data.userId, 'u1')
  assert.equal(item('w1').status, 'cancelled')
  assert.equal(withdrawal('w1').status, 'rejected')
  assert.equal(withdrawal('w1').reject_reason, 'Wrong network address')
  assert.equal(state.rejectCalls.length, 1)
  assert.equal(state.rejectCalls[0].p_action, 'reject')
  assert.equal(state.rejectCalls[0].p_reason, 'Wrong network address')
  assert.equal(state.rejectCalls[0].p_admin, ACTOR)
  assert.equal(state.refunds, 1)
  assert.equal(state.balances.u1, 2000)

  const second = await queue.rejectTronPayout(db, 'w1', 'Duplicate click', ACTOR)
  assert.equal(second.ok, false)
  assert.equal(second.status, 409)
  assert.equal(second.code, 'already_rejected')
  assert.equal(state.rejectCalls.length, 1, 'no second refund RPC call')
  assert.equal(state.refunds, 1)
  assert.equal(state.balances.u1, 2000)
})

test('concurrent rejects refund only once', async () => {
  const { db, state } = makeQueue()
  const results = await Promise.all([
    queue.rejectTronPayout(db, 'w1', 'First reason', 'admin-a@example.com'),
    queue.rejectTronPayout(db, 'w1', 'Second reason', 'admin-b@example.com'),
  ])
  assert.equal(results.filter((r) => r.ok).length, 1)
  assert.equal(results.filter((r) => !r.ok).length, 1)
  assert.equal(state.refunds, 1)
  assert.equal(state.rejectCalls.length, 1)
})

test('an approved payout can still be rejected and refunded; a sent payout cannot', async () => {
  const { db, state, item, withdrawal } = makeQueue()
  assert.equal((await queue.approveTronPayout(db, 'w1', ACTOR)).ok, true)
  const rejected = await queue.rejectTronPayout(db, 'w1', 'Sent to wrong user', ACTOR)
  assert.equal(rejected.ok, true)
  assert.equal(item('w1').status, 'cancelled')
  assert.equal(withdrawal('w1').status, 'rejected')
  assert.equal(state.refunds, 1)

  const sent = await queue.rejectTronPayout(db, 'w-sent', 'Too late', ACTOR)
  assert.equal(sent.ok, false)
  assert.equal(sent.status, 409)
  assert.equal(state.refunds, 1)
})

test('reject reverts the item when the refund RPC fails', async () => {
  const { db, state, item, withdrawal } = makeQueue({ failAction: 'reject' })
  const result = await queue.rejectTronPayout(db, 'w1', 'Wrong address', ACTOR)
  assert.equal(result.ok, false)
  assert.equal(result.status, 409)
  assert.equal(state.refunds, 0)
  assert.equal(item('w1').status, 'awaiting_approval')
  assert.equal(withdrawal('w1').status, 'pending')
})

test('bulk approve handles up to 50 ids, skips failures and rejects oversized batches', async () => {
  const { db, state, item } = makeQueue({
    items: [
      { withdrawal_id: 'w1', user_id: 'u1', status: 'awaiting_approval', address: ADDRESS, is_new_address: true, estimate_trx_sun: '1' },
      { withdrawal_id: 'w2', user_id: 'u2', status: 'awaiting_approval', address: ADDRESS, is_new_address: false, estimate_trx_sun: '2' },
      { withdrawal_id: 'w3', user_id: 'u3', status: 'approved', address: ADDRESS, is_new_address: false, estimate_trx_sun: '3' },
    ],
  })

  const result = await queue.bulkApproveTronPayouts(db, ['w1', 'w2', 'w3', 'w1'], ACTOR)
  assert.equal(result.ok, true)
  assert.deepEqual(result.approved.map((row) => row.withdrawalId).sort(), ['w1', 'w2'])
  assert.equal(result.failed.length, 1)
  assert.equal(result.failed[0].withdrawalId, 'w3')
  assert.match(result.failed[0].error, /already approved/i)
  assert.equal(item('w1').status, 'approved')
  assert.equal(item('w2').status, 'approved')
  assert.equal(state.approveCalls.length, 2, 'duplicate ids in the batch are de-duplicated')

  const tooMany = await queue.bulkApproveTronPayouts(db, Array.from({ length: 51 }, (_, i) => `id-${i}`), ACTOR)
  assert.equal(tooMany.ok, false)
  assert.equal(tooMany.status, 400)
  assert.match(tooMany.error, /50/)

  const empty = await queue.bulkApproveTronPayouts(db, [], ACTOR)
  assert.equal(empty.ok, false)
  assert.equal(empty.status, 400)

  const invalid = await queue.bulkApproveTronPayouts(db, ['', 5], ACTOR)
  assert.equal(invalid.ok, false)
})

test('block address upserts the payout address into the TRON blocklist', async () => {
  const { db } = makeQueue()
  const result = await queue.blockTronPayoutAddress(db, 'w1', 'Reported stolen funds', ACTOR)
  assert.equal(result.ok, true)
  assert.equal(result.data.address, ADDRESS)
  const blocked = db.rows('tron_blocked_addresses')
  assert.equal(blocked.length, 1)
  assert.equal(blocked[0].address, ADDRESS)
  assert.equal(blocked[0].reason, 'Reported stolen funds')
  assert.equal(blocked[0].created_by, ACTOR)

  const again = await queue.blockTronPayoutAddress(db, 'w2', '', ACTOR)
  assert.equal(again.ok, true)
  assert.equal(db.rows('tron_blocked_addresses').length, 1, 'upsert keeps a single row per address')
})
