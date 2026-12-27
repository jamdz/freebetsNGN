import { createHmac, timingSafeEqual } from 'node:crypto'

const MIN_SECRET_LENGTH = 32
const TOKEN_TTL_MS = 10 * 60 * 1000
const BASE64URL_PATTERN = /^[A-Za-z0-9_-]+$/

export type AdFrameTokenInput = { page: string; slot: string | number }

type AdFrameTokenClaims = { p: string; s: string; e: number }

function adFrameSecret() {
  const secret = process.env.AD_FRAME_SECRET ?? ''
  return secret.length >= MIN_SECRET_LENGTH ? secret : null
}

export function isAdFrameTokenEnabled() {
  return adFrameSecret() !== null
}

function sign(payload: string, secret: string) {
  return createHmac('sha256', secret).update(payload).digest('base64url')
}

export function signAdFrameToken({ page, slot }: AdFrameTokenInput, issuedAt = Date.now()) {
  const secret = adFrameSecret()
  if (!secret) throw new Error('AD_FRAME_SECRET must be at least 32 characters before ad-frame tokens can be signed.')
  const claims: AdFrameTokenClaims = { p: String(page), s: String(slot), e: issuedAt + TOKEN_TTL_MS }
  const payload = Buffer.from(JSON.stringify(claims), 'utf8').toString('base64url')
  return `${payload}.${sign(payload, secret)}`
}

export function verifyAdFrameToken(token: string, page: string, slot: string | number, now = Date.now()) {
  const secret = adFrameSecret()
  if (!secret) return false
  const parts = token.split('.')
  if (parts.length !== 2) return false
  const [payload, provided] = parts
  if (!BASE64URL_PATTERN.test(payload) || !BASE64URL_PATTERN.test(provided)) return false
  const expected = Buffer.from(sign(payload, secret), 'base64url')
  const actual = Buffer.from(provided, 'base64url')
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) return false
  let claims: unknown
  try { claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) } catch { return false }
  if (!claims || typeof claims !== 'object' || Array.isArray(claims)) return false
  const { p, s, e } = claims as Partial<AdFrameTokenClaims>
  if (typeof p !== 'string' || typeof s !== 'string' || typeof e !== 'number' || !Number.isFinite(e)) return false
  if (p !== String(page) || s !== String(slot)) return false
  return now < e
}
