import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { buildCsp } from '../lib/csp.mjs'

const [route, adManager, pageSlots, adminPanel, helper, proxy] = await Promise.all([
  readFile(new URL('../app/ad-frame/route.ts', import.meta.url), 'utf8'),
  readFile(new URL('../components/ads/AdManager.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../components/ads/PageAdSlots.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../components/admin/ads-offers-panel.tsx', import.meta.url), 'utf8'),
  readFile(new URL('../lib/ad-frame-client.ts', import.meta.url), 'utf8'),
  readFile(new URL('../proxy.ts', import.meta.url), 'utf8'),
])

function directiveTokens(csp, name) {
  const directive = csp.split('; ').find((item) => item === name || item.startsWith(`${name} `))
  return directive ? directive.split(/\s+/).slice(1) : []
}

test('ad-frame responses use the narrow standalone CSP and remain private and non-cacheable', () => {
  assert.match(route, /'Content-Security-Policy':\s*"default-src 'none';[^"]*img-src https: data:/)
  assert.match(route, /'Cache-Control':\s*'private, no-store, max-age=0, must-revalidate'/)
  assert.match(route, /headers:\s*\{\s*\.\.\.securityHeaders,\s*'Cache-Control':\s*'private, no-store'\s*\}/)
  assert.match(route, /new Response\(null,\s*\{\s*status:\s*204,\s*headers\s*\}\)/)
  assert.doesNotMatch(route, /static\.nresystems\.com/)
})

test('same-origin ad frames keep the restrictive sandbox and only the helper can grant same-origin access', () => {
  for (const source of [route, adManager, pageSlots, adminPanel, proxy]) {
    assert.doesNotMatch(source, /allow-same-origin/)
  }
  assert.match(adminPanel, /sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"/)
  for (const source of [adManager, pageSlots]) {
    assert.doesNotMatch(source, /sandbox="allow-scripts/)
    assert.match(source, /sandbox=\{adFrameSandbox\(src\)\}/)
  }
  assert.match(helper, /'allow-scripts allow-popups allow-popups-to-escape-sandbox'/)
  assert.match(helper, /origin !== window\.location\.origin \? `\$\{BASE_SANDBOX\} allow-same-origin` : BASE_SANDBOX/)
})

test('native ad height messages are only accepted from the origin of the frame URL', () => {
  for (const source of [adManager, pageSlots]) {
    assert.match(source, /isAdFrameMessageOrigin\(frame\.src, event\.origin\)/)
  }
  assert.match(helper, /messageOrigin === origin/)
})

test('diagnostic frame remains gated by consent and admin authorization', () => {
  assert.match(route, /const debug = params\.get\('debug'\) === '1' && hasAdConsent && await hasAdminSession\(\)/)
  assert.match(route, /if \(!hasAdConsent\) return empty\(false\)/)
})

test('the separate ad-frame host requires a signed token, drops X-Frame-Options, and never enters debug mode', () => {
  assert.match(route, /const debug = [^\n]*await hasAdminSession\(\) && !onAdFrameHost/)
  assert.match(route, /if \(onAdFrameHost\) \{\s*if \(!pageParam \|\| !AD_PAGES\.includes\(pageParam as AdPage\)/)
  assert.match(route, /verifyAdFrameToken\(params\.get\('t'\) \?\? '', pageParam, slotParam\)/)
  assert.match(route, /delete headers\['X-Frame-Options'\]/)
  assert.match(route, /replace\("frame-ancestors 'self'", `frame-ancestors \$\{siteOrigin \?\? "'self'"\}`\)/)
  assert.doesNotMatch(route, /frame-ancestors \*|\*\./)
})

test('the ad-frame origin host only serves /ad-frame and does so before any auth redirect', () => {
  assert.match(proxy, /process\.env\.AD_FRAME_ORIGIN/)
  assert.match(proxy, /if \(pathname !== '\/ad-frame'\) return new NextResponse\('Not Found', \{ status: 404 \}\)/)
  assert.ok(proxy.indexOf("pathname !== '/ad-frame'") < proxy.indexOf('await updateSession(request)'))
})

test('CSP frame-src includes the ad-frame origin in strict and ad-page policies without wildcards', () => {
  const previous = process.env.AD_FRAME_ORIGIN
  try {
    delete process.env.AD_FRAME_ORIGIN
    assert.equal(directiveTokens(buildCsp('strict'), 'frame-src').includes('https://ads-frame.example.test'), false)
    process.env.AD_FRAME_ORIGIN = 'https://ads-frame.example.test/'
    for (const mode of ['strict', 'ad-page']) {
      const frameSrc = directiveTokens(buildCsp(mode), 'frame-src')
      assert.equal(frameSrc.includes('https://ads-frame.example.test'), true)
      assert.equal(frameSrc.includes('*'), false)
    }
    process.env.AD_FRAME_ORIGIN = 'http://insecure.example.test'
    assert.equal(directiveTokens(buildCsp('strict'), 'frame-src').includes('http://insecure.example.test'), false)
  } finally {
    if (previous === undefined) delete process.env.AD_FRAME_ORIGIN
    else process.env.AD_FRAME_ORIGIN = previous
  }
})
