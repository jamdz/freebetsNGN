import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'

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

const rate = await import('../lib/server/tron/rate.ts')
const settingsModule = await import('../lib/server/tron/settings.ts')

const NOW = Date.parse('2026-12-30T12:00:00.000Z')

function settings(overrides = {}) {
  return {
    ...settingsModule.TRON_SETTINGS_DEFAULTS,
    updated_at: '2026-12-30T11:00:00.000Z',
    ...overrides,
  }
}

function fakeRateDb(row) {
  const calls = []
  const chain = {
    select: () => chain,
    eq: (column, value) => { calls.push(['eq', column, value]); return chain },
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
  }
  return { from: (table) => { calls.push(['from', table]); return chain }, calls }
}

test('NGN per TRX multiplies TRX/USD by NGN/USD without float math', () => {
  // 0.30 USD per TRX and 1,500 NGN per USD → 450 NGN per TRX (micro units)
  assert.equal(rate.deriveNgnPerTrxMicro(1_500_000_000n, 300_000n), 450_000_000n)
  assert.equal(rate.deriveNgnPerTrxMicro(1_600_000_000n, 320_000n), 512_000_000n)
  // Matches a live CoinGecko quote: $0.286185 per TRX at ₦1,390.88/USD → ₦398.05 per TRX
  assert.equal(rate.deriveNgnPerTrxMicro(1_390_883_519n, 286_185n), 398_049_999n)
  assert.throws(() => rate.deriveNgnPerTrxMicro(0n, 300_000n))
  assert.throws(() => rate.deriveNgnPerTrxMicro(1_500_000_000n, 0n))
})

test('manual rate mode applies the markup in integer maths', async () => {
  const resolved = await rate.resolveTronRate(fakeRateDb(null), settings({
    rate_mode: 'manual',
    manual_trx_usd_micro: 300_000,
    manual_ngn_per_usd_micro: 1_500_000_000,
    markup_pct: '1.50',
  }), { now: NOW })
  assert.equal('rate' in resolved, true)
  assert.equal(resolved.rate.source, 'manual')
  assert.equal(resolved.rate.baseNgnPerTrxMicro, 450_000_000n)
  assert.equal(resolved.rate.ngnPerTrxMicro, 456_750_000n)
  assert.equal(resolved.rate.baseUsdPerTrxMicro, 300_000n)
  assert.equal(resolved.rate.usdPerTrxMicro, 304_500n)
  assert.equal(resolved.rate.markupPct, 1.5)
  assert.equal(resolved.rate.ageMinutes, 60)
})

test('manual rate mode refuses to quote without both manual rates', async () => {
  const missingUsd = await rate.resolveTronRate(fakeRateDb(null), settings({ rate_mode: 'manual', manual_ngn_per_usd_micro: 1_500_000_000 }), { now: NOW })
  assert.deepEqual(missingUsd, { error: 'Manual TRX rate is not set' })
  const missingBoth = await rate.resolveTronRate(fakeRateDb(null), settings({ rate_mode: 'manual' }), { now: NOW })
  assert.deepEqual(missingBoth, { error: 'Manual TRX rate is not set' })
})

test('API rate mode uses a fresh fx_rate_log row and refuses stale rates', async () => {
  const fresh = { trx_usd_micro: 300_000, ngn_per_usd_micro: 1_500_000_000, fetched_at: new Date(NOW - 5 * 60_000).toISOString() }
  const fromFresh = await rate.resolveTronRate(fakeRateDb(fresh), settings({ rate_mode: 'api' }), { allowFetch: false, now: NOW })
  assert.equal('rate' in fromFresh, true)
  assert.equal(fromFresh.rate.source, 'api')
  assert.equal(fromFresh.rate.ngnPerTrxMicro, 450_000_000n)
  assert.equal(fromFresh.rate.ageMinutes, 5)

  const live = { trx_usd_micro: 286_185, ngn_per_usd_micro: 1_390_883_519, fetched_at: new Date(NOW - 60_000).toISOString() }
  const fromLive = await rate.resolveTronRate(fakeRateDb(live), settings({ rate_mode: 'api' }), { allowFetch: false, now: NOW })
  assert.equal('rate' in fromLive, true)
  assert.equal(fromLive.rate.ngnPerTrxMicro, 398_049_999n, '₦398.05 per TRX, not ₦4,860')

  const stale = { trx_usd_micro: 300_000, ngn_per_usd_micro: 1_500_000_000, fetched_at: new Date(NOW - 16 * 60_000).toISOString() }
  const fromStale = await rate.resolveTronRate(fakeRateDb(stale), settings({ rate_mode: 'api', rate_max_age_minutes: 15 }), { allowFetch: false, now: NOW })
  assert.equal('error' in fromStale, true)
  assert.match(fromStale.error, /stale/i)

  const fromMissing = await rate.resolveTronRate(fakeRateDb(null), settings({ rate_mode: 'api' }), { allowFetch: false, now: NOW })
  assert.equal('error' in fromMissing, true)
  assert.match(fromMissing.error, /unavailable/i)
})

test('rate freshness windows and markup bounds are validated', () => {
  const at = new Date(NOW).toISOString()
  assert.equal(rate.isRateFresh(at, 15, NOW), true)
  assert.equal(rate.isRateFresh(at, 15, NOW + 15 * 60_000), true)
  assert.equal(rate.isRateFresh(at, 15, NOW + 15 * 60_000 + 1), false)
  assert.equal(rate.isRateFresh('not-a-date', 15, NOW), false)
  assert.equal(rate.isRateFresh(at, 0, NOW), false)

  assert.equal(rate.markupBpsFromPct(0), 0)
  assert.equal(rate.markupBpsFromPct('1.25'), 125)
  assert.equal(rate.markupBpsFromPct(50), 5000)
  assert.equal(rate.markupBpsFromPct(50.01), null)
  assert.equal(rate.markupBpsFromPct(-1), null)
  assert.equal(rate.markupBpsFromPct(null), null)
})

test('settings defaults are safe: manual mode, paused, automation off', () => {
  const defaults = settingsModule.TRON_SETTINGS_DEFAULTS
  assert.equal(defaults.mode, 'manual')
  assert.equal(defaults.paused, true)
  assert.equal(defaults.automation_enabled, false)
  assert.equal(defaults.deviation_pct, 10)
  assert.equal(defaults.rate_mode, 'manual')
  assert.equal(defaults.rate_max_age_minutes, 15)
  assert.equal(settingsModule.deviationThresholdBps({ deviation_pct: '10.00' }), 1000)
})
