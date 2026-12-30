import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { adminUpdateWithdrawalParams, createWithdrawalParams } from '../lib/tron/withdrawal-rpc.ts'

// Live Postgres signatures. PostgREST resolves RPC arguments by name, so any rename here
// (e.g. p_phone back to p_phone_number, or a missing p_name_match) breaks withdrawals.
const CREATE_WITHDRAWAL_ARGS = [
  'p_user_id', 'p_method', 'p_amount', 'p_network', 'p_phone',
  'p_bank_name', 'p_account_number', 'p_account_name', 'p_name_match', 'p_idempotency_key',
]
const ADMIN_UPDATE_WITHDRAWAL_ARGS = ['p_withdrawal_id', 'p_action', 'p_reference', 'p_reason', 'p_admin']

function mockRpc() {
  const calls = []
  return {
    calls,
    rpc: async (fn, params) => {
      calls.push({ fn, params })
      return { data: null, error: null }
    },
  }
}

test('create_withdrawal is called with exactly the live argument names', async () => {
  const supabase = mockRpc()
  await supabase.rpc('create_withdrawal', createWithdrawalParams({
    userId: 'user-1',
    method: 'airtime',
    amount: 1000,
    network: 'MTN',
    phoneNumber: '08031234567',
    idempotencyKey: 'key-1',
  }))
  assert.equal(supabase.calls.length, 1)
  assert.equal(supabase.calls[0].fn, 'create_withdrawal')
  assert.deepEqual(Object.keys(supabase.calls[0].params).sort(), [...CREATE_WITHDRAWAL_ARGS].sort())
  assert.equal(supabase.calls[0].params.p_phone, '08031234567')
  assert.equal(supabase.calls[0].params.p_name_match, false)
  assert.equal('p_phone_number' in supabase.calls[0].params, false)
})

test('create_withdrawal maps bank and tron fields without extra keys', async () => {
  const supabase = mockRpc()
  await supabase.rpc('create_withdrawal', createWithdrawalParams({
    userId: 'user-1',
    method: 'bank',
    amount: 5000,
    bankName: 'Test Bank',
    accountNumber: '0123456789',
    accountName: 'Ada Lovelace',
    nameMatch: true,
    idempotencyKey: 'key-2',
  }))
  await supabase.rpc('create_withdrawal', createWithdrawalParams({
    userId: 'user-1',
    method: 'tron',
    amount: 5000,
    accountNumber: 'TJRyWwFs9wTFGZg3JbrVriFbNfCug5tDeC',
    idempotencyKey: 'key-3',
  }))

  const [bank, tron] = supabase.calls.map((call) => call.params)
  assert.deepEqual(bank, {
    p_user_id: 'user-1',
    p_method: 'bank',
    p_amount: 5000,
    p_network: null,
    p_phone: null,
    p_bank_name: 'Test Bank',
    p_account_number: '0123456789',
    p_account_name: 'Ada Lovelace',
    p_name_match: true,
    p_idempotency_key: 'key-2',
  })
  assert.equal(tron.p_network, null)
  assert.equal(tron.p_phone, null)
  assert.equal(tron.p_bank_name, null)
  assert.equal(tron.p_account_number, 'TJRyWwFs9wTFGZg3JbrVriFbNfCug5tDeC')
  assert.equal(tron.p_account_name, null)
  assert.equal(tron.p_name_match, false)
})

test('admin_update_withdrawal is called with exactly the live argument names', async () => {
  const supabase = mockRpc()
  await supabase.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
    withdrawalId: 'wd-1',
    action: 'mark_sent',
    reference: 'txid-1',
    reason: null,
    admin: 'ops@example.com',
  }))
  await supabase.rpc('admin_update_withdrawal', adminUpdateWithdrawalParams({
    withdrawalId: 'wd-2',
    action: 'approve',
    admin: undefined,
  }))

  const [sent, approved] = supabase.calls.map((call) => call.params)
  assert.deepEqual(Object.keys(sent).sort(), [...ADMIN_UPDATE_WITHDRAWAL_ARGS].sort())
  assert.deepEqual(sent, {
    p_withdrawal_id: 'wd-1',
    p_action: 'mark_sent',
    p_reference: 'txid-1',
    p_reason: null,
    p_admin: 'ops@example.com',
  })
  assert.equal(approved.p_reference, null)
  assert.equal(approved.p_reason, null)
  assert.equal(approved.p_admin, null)
})

test('every live RPC caller goes through the shared parameter builders', async () => {
  const files = await Promise.all([
    'app/api/withdrawals/route.ts',
    'app/api/admin/withdrawals/[id]/action/route.ts',
    'app/api/admin/withdrawals/bulk/route.ts',
    'app/api/webhooks/bank/route.ts',
    'lib/server/tron/payout.ts',
  ].map(async (file) => [file, await readFile(new URL(`../${file}`, import.meta.url), 'utf8')]))

  for (const [file, source] of files) {
    assert.doesNotMatch(source, /p_phone_number/, `${file} must not use the removed p_phone_number argument`)
    assert.doesNotMatch(source, /rpc\('create_withdrawal',\s*\{/, `${file} must use createWithdrawalParams`)
    assert.doesNotMatch(source, /rpc\('admin_update_withdrawal',\s*\{/, `${file} must use adminUpdateWithdrawalParams`)
  }
})
