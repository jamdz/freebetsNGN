import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const { checkTronAddressPolicy, validateTronAddressFormat } = await import('../lib/tron/payout-address.ts')

// Address derived from the well-known throwaway test key 0x…01.
const VALID = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'
const WALLET = 'TJRyWwFs9wTFGZg3JbrVriFbNfCug5tDeC'
const ZERO = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
// TronWeb.isAddress accepts 41-prefixed hex; it still has to be rejected for missing the T prefix.
const HEX_41 = '417e5f4552091a69125d5dfcb7b8c2659029395bdf'

test('accepts a valid T-address and trims whitespace', () => {
  assert.deepEqual(validateTronAddressFormat(VALID), { ok: true, address: VALID })
  assert.deepEqual(validateTronAddressFormat(`  ${VALID}\n`), { ok: true, address: VALID })
  assert.deepEqual(validateTronAddressFormat(WALLET), { ok: true, address: WALLET })
})

test('address matrix: missing, wrong prefix, malformed, bad checksum, zero address', () => {
  assert.equal(validateTronAddressFormat('').code, 'missing')
  assert.equal(validateTronAddressFormat(null).code, 'missing')
  assert.equal(validateTronAddressFormat('   ').code, 'missing')

  const hex = validateTronAddressFormat(HEX_41)
  assert.equal(hex.ok, false)
  assert.equal(hex.code, 'wrong_prefix')

  const lowercase = validateTronAddressFormat(VALID.toLowerCase())
  assert.equal(lowercase.ok, false)
  assert.equal(lowercase.code, 'invalid')

  const checksum = validateTronAddressFormat('TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HD')
  assert.equal(checksum.ok, false)
  assert.equal(checksum.code, 'invalid')

  const short = validateTronAddressFormat('TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2H')
  assert.equal(short.ok, false)
  assert.equal(short.code, 'invalid')

  const zero = validateTronAddressFormat(ZERO)
  assert.equal(zero.ok, false)
  assert.equal(zero.code, 'zero')
})

test('policy matrix: payout wallet itself, blocklisted, contract, clean', () => {
  const base = { payoutWalletAddress: WALLET, blocklisted: false, isContract: false }

  assert.deepEqual(checkTronAddressPolicy(VALID, base), { ok: true })

  const walletItself = checkTronAddressPolicy(WALLET, base)
  assert.equal(walletItself.ok, false)
  assert.equal(walletItself.code, 'payout_wallet')

  const blocked = checkTronAddressPolicy(VALID, { ...base, blocklisted: true })
  assert.equal(blocked.ok, false)
  assert.equal(blocked.code, 'blocklisted')

  const contract = checkTronAddressPolicy(VALID, { ...base, isContract: true })
  assert.equal(contract.ok, false)
  assert.equal(contract.code, 'contract')

  // The payout wallet check wins even if the address is also a contract.
  const walletAndContract = checkTronAddressPolicy(WALLET, { ...base, isContract: true })
  assert.equal(walletAndContract.code, 'payout_wallet')
})
