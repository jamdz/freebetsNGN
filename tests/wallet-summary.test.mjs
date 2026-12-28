import assert from 'node:assert/strict'
import test from 'node:test'
import { parseWalletSummary } from '../lib/wallet.ts'

test('reads the available balance from the live wallet_summary payload', () => {
  assert.deepEqual(
    parseWalletSummary({ by_type: { prize: 300, offer: '150' }, pending: 50, available_cash: 450, available_promo: 100 }),
    { available: 450, availablePromo: 100, pending: 50, byType: { prize: 300, offer: 150 } },
  )
})

test('accepts legacy field names and array payloads', () => {
  assert.deepEqual(parseWalletSummary([{ available: 80, available_promo: 20, pending: 0 }]), { available: 80, availablePromo: 20, pending: 0, byType: {} })
  assert.deepEqual(parseWalletSummary({ total_available: 35 }), { available: 35, availablePromo: 0, pending: 0, byType: {} })
})

test('keeps a zero balance distinguishable from a missing summary', () => {
  assert.deepEqual(parseWalletSummary({ by_type: {}, pending: 0, available_cash: 0, available_promo: 0 }), { available: 0, availablePromo: 0, pending: 0, byType: {} })
  assert.equal(parseWalletSummary(null), null)
  assert.equal(parseWalletSummary({}), null)
  assert.equal(parseWalletSummary({ available_cash: 'not-a-number' }), null)
})
