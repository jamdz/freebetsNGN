import assert from 'node:assert/strict'
import test from 'node:test'
import { applyMarkup, deviationBps, formatMicro, formatTrx, parseDecimalToMicro, quoteSunForNaira, toWholeBigInt } from '../lib/tron/amount.ts'

test('quotes NGN to sun rounding down', () => {
  // 1 TRX = 250 NGN
  assert.equal(quoteSunForNaira(5000n, 250_000_000n), 20_000_000n)
  assert.equal(formatTrx(quoteSunForNaira(5000n, 250_000_000n)), '20')
  // 2000 / 333 = 6.006006006… → floor 6.006006 TRX
  assert.equal(quoteSunForNaira(2000n, 333_000_000n), 6_006_006n)
  // 100 / 333 = 0.3003003… → floor 0.3003 TRX, never rounds up to 0.300301
  assert.equal(quoteSunForNaira(100n, 333_000_000n), 300_300n)
  assert.equal(formatTrx(300_300n), '0.3003')
})

test('quote rejects non-positive amounts and rates', () => {
  assert.throws(() => quoteSunForNaira(0n, 250_000_000n))
  assert.throws(() => quoteSunForNaira(5000n, 0n))
})

test('applies the markup in basis points without floats', () => {
  assert.equal(applyMarkup(250_500_000n, 250), 256_762_500n)
  assert.equal(applyMarkup(250_000_000n, 0), 250_000_000n)
  assert.throws(() => applyMarkup(250_000_000n, -1))
  assert.throws(() => applyMarkup(250_000_000n, 5001))
})

test('parses admin decimal rates into micro units', () => {
  assert.equal(parseDecimalToMicro('250.5'), 250_500_000n)
  assert.equal(parseDecimalToMicro(0.29), 290_000n)
  assert.equal(parseDecimalToMicro('250'), 250_000_000n)
  assert.equal(parseDecimalToMicro('1.1234567'), null, 'more than 6 decimals')
  assert.equal(parseDecimalToMicro('-5'), null)
  assert.equal(parseDecimalToMicro('1e3'), null)
  assert.equal(parseDecimalToMicro(''), null)
})

test('formats micro rates and TRX amounts', () => {
  assert.equal(formatMicro(250_500_000n), '250.5')
  assert.equal(formatMicro(290_000n), '0.29')
  assert.equal(formatTrx(1n), '0.000001')
  assert.equal(formatTrx(0n), '0')
})

test('reads whole naira amounts from numeric strings', () => {
  assert.equal(toWholeBigInt('5000.00'), 5000n)
  assert.equal(toWholeBigInt(5000), 5000n)
  assert.equal(toWholeBigInt('5000.50'), null)
  assert.equal(toWholeBigInt(5000.5), null)
  assert.equal(toWholeBigInt('abc'), null)
})

test('measures rate deviation in basis points', () => {
  assert.equal(deviationBps(20_000_000n, 22_000_000n), 1000)
  assert.equal(deviationBps(20_000_000n, 18_000_000n), 1000)
  assert.equal(deviationBps(20_000_000n, 21_900_000n), 950)
  assert.equal(deviationBps(0n, 5n), 1_000_000)
})
