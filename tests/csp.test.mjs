import assert from 'node:assert/strict'
import test from 'node:test'
import { buildCsp } from '../lib/csp.mjs'

function parseCsp(csp) {
  return new Map(csp.split('; ').map((directive) => {
    const separator = directive.indexOf(' ')
    return separator === -1 ? [directive, ''] : [directive.slice(0, separator), directive.slice(separator + 1)]
  }))
}

function tokens(value = '') {
  return value.split(/\s+/).filter(Boolean)
}

const strict = parseCsp(buildCsp('strict'))
const adPage = parseCsp(buildCsp('ad-page'))

test('strict CSP has no relaxed source tokens, blob connect source, worker, or media directive', () => {
  assert.equal(tokens(strict.get('connect-src')).includes('https:'), false)
  assert.equal(tokens(strict.get('img-src')).includes('https:'), false)
  assert.equal(tokens(strict.get('connect-src')).includes('blob:'), false)
  assert.equal(strict.has('worker-src'), false)
  assert.equal(strict.has('media-src'), false)
})

test('ad-page CSP relaxes only connect, image, media, and worker sources', () => {
  assert.equal(tokens(adPage.get('connect-src')).includes('https:'), true)
  assert.equal(tokens(adPage.get('img-src')).includes('https:'), true)
  assert.deepEqual(tokens(adPage.get('media-src')), ["'self'", 'https:'])
  assert.deepEqual(tokens(adPage.get('worker-src')), ["'self'", 'blob:'])
  assert.deepEqual(tokens(adPage.get('connect-src')), [...tokens(strict.get('connect-src')), 'https:'])
  assert.deepEqual(tokens(adPage.get('img-src')), [...tokens(strict.get('img-src')), 'https:'])
})

test('all other directives are identical between strict and ad-page CSP', () => {
  const relaxed = new Set(['connect-src', 'img-src', 'media-src', 'worker-src'])
  for (const [name, value] of strict) {
    if (!relaxed.has(name)) assert.equal(adPage.get(name), value, `${name} differs`)
  }
  for (const [name, value] of adPage) {
    if (!relaxed.has(name)) assert.equal(strict.get(name), value, `${name} differs`)
  }
})

test('admin CSP allows no analytics, ad or custom script hosts to load scripts or be contacted', () => {
  const admin = parseCsp(buildCsp('admin'))
  const script = tokens(admin.get('script-src'))
  const connect = tokens(admin.get('connect-src'))

  for (const host of ['https://www.googletagmanager.com', 'https://www.google-analytics.com', 'https://quge5.com', 'https://*.adsterra.com', 'https://czernik.org']) {
    assert.equal(script.includes(host), false, `${host} must not be a script source`)
  }
  for (const host of ['https://www.googletagmanager.com', 'https://www.google-analytics.com', 'https://6opo.com', 'https://*.adsterra.com']) {
    assert.equal(connect.includes(host), false, `${host} must not be a connect source`)
  }
  assert.equal(script.includes("'self'"), true)
  assert.equal(connect.includes("'self'"), true)
  assert.equal(admin.get('script-src').includes('https:'), false)
  assert.equal(admin.get('script-src').includes('quge5'), false)
  assert.equal(admin.get('connect-src').includes('https:'), false)
  assert.deepEqual(script, tokens(strict.get('script-src')).filter((token) => token === "'self'" || token === "'unsafe-inline'" || token === "'unsafe-eval'"))
  assert.equal(admin.get('object-src'), "'none'")
  assert.equal(admin.get('img-src'), strict.get('img-src'))
  assert.equal(admin.get('frame-src'), strict.get('frame-src'))
  assert.equal(admin.get('frame-ancestors'), "'self'")
})
