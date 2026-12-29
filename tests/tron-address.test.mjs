import assert from 'node:assert/strict'
import test from 'node:test'
import { TRON_ADDRESS_PATTERN, TRON_ZERO_ADDRESS, base58Decode, base58Encode, encodeTronAddress, isZeroTronAddress, isValidTronAddress, normalizeTronAddress } from '../lib/tron/address.ts'
import * as clientConstants from '../lib/tron/constants.ts'

// Address derived from the well-known throwaway test key 0x…01.
const VECTOR = 'TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HC'

test('accepts base58check TRON addresses and rejects everything else', () => {
  assert.equal(isValidTronAddress(VECTOR), true)
  assert.equal(isValidTronAddress(TRON_ZERO_ADDRESS), true)
  assert.equal(isValidTronAddress('TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2HD'), false, 'wrong checksum')
  assert.equal(isValidTronAddress('0x7e5f4552091a69125d5dfcb7b8c2659029395bdf'), false, 'hex is not a TRON address')
  assert.equal(isValidTronAddress(VECTOR.toLowerCase()), false, 'case matters in base58')
  assert.equal(isValidTronAddress(`${VECTOR} `), false, 'raw validator does not trim')
  assert.equal(isValidTronAddress(null), false)
  assert.equal(isValidTronAddress('TMVQGm1qAQYVdetCeGRRkTWYYrLXuHK2H'), false, 'too short')
})

test('normalizes user input by trimming and validating', () => {
  assert.equal(normalizeTronAddress(`  ${VECTOR}\n`), VECTOR)
  assert.equal(normalizeTronAddress(' Tnot-an-address '), null)
})

test('the zero address decodes to version 0x41 plus twenty zero bytes', () => {
  assert.equal(isZeroTronAddress(TRON_ZERO_ADDRESS), true)
  assert.equal(isZeroTronAddress(VECTOR), false)
  assert.equal(base58Encode(base58Decode(TRON_ZERO_ADDRESS)), TRON_ZERO_ADDRESS)
})

test('re-encodes a 20-byte public key hash back to the same address', () => {
  const payload = base58Decode(VECTOR)
  assert.equal(payload.length, 25)
  assert.equal(payload[0], 0x41)
  assert.equal(encodeTronAddress(payload.subarray(1, 21)), VECTOR)
  assert.equal(TRON_ADDRESS_PATTERN.test(VECTOR), true)
})

test('base58 rejects characters outside the alphabet', () => {
  assert.equal(base58Decode('0OIl'), null)
})

test('client-safe constants match the validator', () => {
  assert.equal(clientConstants.TRON_ADDRESS_PATTERN.source, TRON_ADDRESS_PATTERN.source)
  assert.equal(clientConstants.TRON_ZERO_ADDRESS, TRON_ZERO_ADDRESS)
})
