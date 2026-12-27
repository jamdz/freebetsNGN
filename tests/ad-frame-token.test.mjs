import assert from 'node:assert/strict'
import test from 'node:test'
import { isAdFrameTokenEnabled, signAdFrameToken, verifyAdFrameToken } from '../lib/server/ad-frame-token.ts'

const SECRET = 'ad-frame-test-secret'.padEnd(40, 'x')
process.env.AD_FRAME_SECRET = SECRET

test('a valid token is accepted for its own page and slot', () => {
  const token = signAdFrameToken({ page: 'Home', slot: '0' })
  assert.equal(token.split('.').length, 2)
  assert.equal(verifyAdFrameToken(token, 'Home', '0'), true)
  assert.equal(verifyAdFrameToken(token, 'Home', 0), true)
})

test('tampered payloads and signatures are rejected', () => {
  const token = signAdFrameToken({ page: 'Home', slot: '0' })
  const [payload, signature] = token.split('.')
  const flipped = `${payload.slice(0, -1)}${payload.endsWith('A') ? 'B' : 'A'}.${signature}`
  const badSignature = `${payload}.${signature.slice(0, -1)}${signature.endsWith('A') ? 'B' : 'A'}`
  assert.equal(verifyAdFrameToken(flipped, 'Home', '0'), false)
  assert.equal(verifyAdFrameToken(badSignature, 'Home', '0'), false)
  assert.equal(verifyAdFrameToken(`${token}.extra`, 'Home', '0'), false)
  assert.equal(verifyAdFrameToken('not-a-token', 'Home', '0'), false)
  assert.equal(verifyAdFrameToken('', 'Home', '0'), false)
})

test('expired tokens are rejected', () => {
  const expired = signAdFrameToken({ page: 'Home', slot: '0' }, Date.now() - 11 * 60 * 1000)
  assert.equal(verifyAdFrameToken(expired, 'Home', '0'), false)
})

test('tokens are rejected for another page or slot', () => {
  const token = signAdFrameToken({ page: 'Home', slot: '0' })
  assert.equal(verifyAdFrameToken(token, 'Earn', '0'), false)
  assert.equal(verifyAdFrameToken(token, 'Home', '1'), false)
})

test('a token signed with another secret is rejected', () => {
  const token = signAdFrameToken({ page: 'Home', slot: '0' })
  process.env.AD_FRAME_SECRET = 'another-ad-frame-secret'.padEnd(40, 'y')
  try {
    assert.equal(verifyAdFrameToken(token, 'Home', '0'), false)
  } finally {
    process.env.AD_FRAME_SECRET = SECRET
  }
})

test('the feature is off when the secret is missing or shorter than 32 characters', () => {
  const token = signAdFrameToken({ page: 'Home', slot: '0' })
  process.env.AD_FRAME_SECRET = 'too-short'
  try {
    assert.equal(isAdFrameTokenEnabled(), false)
    assert.equal(verifyAdFrameToken(token, 'Home', '0'), false)
    assert.throws(() => signAdFrameToken({ page: 'Home', slot: '0' }))
  } finally {
    process.env.AD_FRAME_SECRET = SECRET
  }
  assert.equal(isAdFrameTokenEnabled(), true)
})
