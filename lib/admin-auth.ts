import 'server-only'
import { cookies, headers } from 'next/headers'
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import bcrypt from 'bcryptjs'
import { createClient as createSupabaseClient } from '@supabase/supabase-js'

export const ADMIN_COOKIE = 'freebet_admin_session'
const SESSION_TTL = 2 * 60 * 60 * 1000
export const ADMIN_STATELESS_SESSION_TTL_SECONDS = SESSION_TTL / 1000

const PREVIEW_HOST_SUFFIXES = ['.v0.build', '.v0.app', '.v0.dev', '.vusercontent.net']

export function isNonProductionAdminEnv(request?: Request) {
  if (process.env.VERCEL_ENV === 'production') return false
  if (process.env.VERCEL_ENV === 'preview') return true
  if (process.env.NODE_ENV !== 'production') return true
  if (!request) return false
  let hostname = ''
  try { hostname = new URL(request.url).hostname.toLowerCase() } catch { return false }
  return PREVIEW_HOST_SUFFIXES.some((suffix) => hostname.endsWith(suffix))
}

async function currentRequestFromPlatformHost(): Promise<Request | undefined> {
  try {
    const host = (await headers()).get('host')
    return host ? new Request(`https://${host}/`) : undefined
  } catch { return undefined }
}

type SessionPayload = { email: string; token: string; mode?: 'stateless'; expiresAt?: number; environment?: 'preview' }
type CreatedAdminSession = { cookie: string; stateless: boolean }

function adminConfig() {
  const sessionSecret = process.env.ADMIN_SESSION_SECRET?.trim()
  const path = process.env.ADMIN_PATH?.trim()
  return { valid: Boolean(sessionSecret && sessionSecret.length >= 32 && path), sessionSecret, path }
}

export function isAdminConfigured(request?: Request) {
  const previewCredentialsConfigured = !isNonProductionAdminEnv(request) || Boolean(process.env.ADMIN_EMAIL?.trim() && (process.env.ADMIN_PASSWORD_HASH_B64?.trim() || process.env.ADMIN_PASSWORD_HASH?.trim()))
  return adminConfig().valid && previewCredentialsConfigured
}
function secret() { const configured = adminConfig().sessionSecret; if (!configured) throw new Error('Admin is not configured'); return configured }
function sign(value: string) { return createHmac('sha256', secret()).update(value).digest('base64url') }
function signSession(payload: SessionPayload) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
  return `${encoded}.${sign(encoded)}`
}
function validSignature(value: string, signature: string) {
  const expected = sign(value)
  return expected.length === signature.length && timingSafeEqual(Buffer.from(expected), Buffer.from(signature))
}
function decode(value?: string | null): SessionPayload | null {
  if (!value || !isAdminConfigured()) return null
  const [payload, signature, ...extra] = value.split('.')
  if (!payload || !signature || extra.length || !validSignature(payload, signature)) return null
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as SessionPayload
    if (typeof parsed.email !== 'string' || typeof parsed.token !== 'string') return null
    if (parsed.mode !== undefined && parsed.mode !== 'stateless') return null
    if (parsed.mode === 'stateless' && (typeof parsed.expiresAt !== 'number' || !Number.isFinite(parsed.expiresAt))) return null
    if (parsed.environment !== undefined && parsed.environment !== 'preview') return null
    return parsed
  } catch { return null }
}
function supabase() {
  return createSupabaseClient(process.env.NEXT_PUBLIC_SUPABASE_URL!, process.env.SUPABASE_SERVICE_ROLE_KEY!, { auth: { autoRefreshToken: false, persistSession: false } })
}
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex') }

export function adminPath() { const configured = adminConfig().path; return configured ? `/${configured.replace(/^\/+|\/+$/g, '')}` : null }
export function isAdminPath(pathname: string) { const configured = adminPath(); return Boolean(configured && pathname.toLowerCase().startsWith(configured.toLowerCase())) }
export function getAdminEmail(value?: string | null) { return decode(value)?.email ?? null }
export function getAdminTokenHash(value?: string | null) { const payload = decode(value); return payload ? tokenHash(payload.token) : null }

const BCRYPT_HASH_PATTERN = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/

function stripSurroundingQuotes(value: string) {
  const match = value.match(/^(['"])([\s\S]*)\1$/)
  return match ? match[2].trim() : value
}

// ADMIN_PASSWORD_HASH_B64 exists because env pipelines can expand the `$` characters inside bcrypt hashes.
export function readAdminPasswordHash(): { hash: string | null; source: 'ADMIN_PASSWORD_HASH_B64' | 'ADMIN_PASSWORD_HASH' | null } {
  const encoded = process.env.ADMIN_PASSWORD_HASH_B64?.trim()
  if (encoded) {
    const decoded = Buffer.from(encoded, 'base64').toString('utf8').trim()
    if (BCRYPT_HASH_PATTERN.test(decoded)) return { hash: decoded, source: 'ADMIN_PASSWORD_HASH_B64' }
  }
  const plain = stripSurroundingQuotes(process.env.ADMIN_PASSWORD_HASH?.trim() ?? '')
  if (!plain) return { hash: null, source: null }
  return { hash: BCRYPT_HASH_PATTERN.test(plain) ? plain : null, source: 'ADMIN_PASSWORD_HASH' }
}

export async function verifyAdminPassword(password: string) {
  const { hash } = readAdminPasswordHash()
  if (!hash) return false
  try { return await bcrypt.compare(password, hash) } catch { return false }
}

export async function verifyAdminCredentials(email: string, password: string, request?: Request) {
  const normalized = email.trim().toLowerCase()
  if (isNonProductionAdminEnv(request)) {
    const expectedEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase()
    const valid = Boolean(expectedEmail && normalized === expectedEmail && await verifyAdminPassword(password))
    return { valid, email: normalized, admin: null, adminUsersRowCount: null, targetAdminHasTotp: null }
  }
  const db = supabase()
  const { data: admins, error } = await db.from('admin_users').select('id,email,password_hash,is_active,totp_secret_ciphertext')
  if (error) throw new Error('ADMIN_DATABASE_UNAVAILABLE')
  const adminUsersRowCount = admins?.length ?? 0
  if (adminUsersRowCount) {
    const targetAdmin = admins?.find((item) => item.email?.toLowerCase() === normalized)
    const admin = targetAdmin?.is_active ? targetAdmin : null
    const targetAdminHasTotp = Boolean(targetAdmin?.totp_secret_ciphertext)
    if (!admin || !(await bcrypt.compare(password, admin.password_hash))) {
      return { valid: false as const, email: normalized, admin: null, adminUsersRowCount, targetAdminHasTotp }
    }
    return { valid: true as const, email: admin.email as string, admin, adminUsersRowCount, targetAdminHasTotp }
  }
  const expectedEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase()
  return { valid: Boolean(expectedEmail && normalized === expectedEmail && await verifyAdminPassword(password)), email: normalized, admin: null, adminUsersRowCount, targetAdminHasTotp: false }
}

export async function verifyReauthPassword(email: string, password: string, request?: Request) {
  const requestContext = request ?? await currentRequestFromPlatformHost()
  if (isNonProductionAdminEnv(requestContext)) {
    return email.trim().toLowerCase() === process.env.ADMIN_EMAIL?.trim().toLowerCase() && verifyAdminPassword(password)
  }
  const db = supabase()
  const { data: admin, error } = await db.from('admin_users').select('password_hash,is_active').eq('email', email).maybeSingle()
  if (error) return false
  if (admin?.is_active) {
    try { return await bcrypt.compare(password, admin.password_hash) } catch { return false }
  }
  if (admin) return false
  return email.toLowerCase() === process.env.ADMIN_EMAIL?.trim().toLowerCase() && verifyAdminPassword(password)
}

function createStatelessAdminSession(email: string, request?: Request): CreatedAdminSession {
  const cookie = signSession({
    email: email.trim().toLowerCase(),
    token: randomBytes(32).toString('base64url'),
    mode: 'stateless',
    expiresAt: Date.now() + SESSION_TTL,
    environment: isNonProductionAdminEnv(request) ? 'preview' : undefined,
  })
  return { cookie, stateless: true }
}

export async function createAdminSession(email: string, request: Request): Promise<CreatedAdminSession> {
  if (isNonProductionAdminEnv(request)) return createStatelessAdminSession(email, request)
  const token = randomBytes(32).toString('base64url')
  const hash = tokenHash(token)
  const adminEmail = email.trim().toLowerCase()
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || request.headers.get('x-real-ip') || 'unknown'
  const userAgent = request.headers.get('user-agent')?.slice(0, 512) || null
  const now = new Date().toISOString()
  try {
    const { error } = await supabase().from('admin_sessions').insert({ admin_email: adminEmail, token_hash: hash, ip, user_agent: userAgent, created_at: now, last_seen_at: now })
    if (!error) return { cookie: signSession({ email: adminEmail, token }), stateless: false }
    console.error('[admin-auth] admin session persistence failed; using stateless fallback', { code: error.code ?? 'unknown' })
  } catch {
    console.error('[admin-auth] admin session persistence failed; using stateless fallback', { code: 'unknown' })
  }
  return createStatelessAdminSession(email, request)
}

export async function revokeAdminSession(value?: string | null) {
  const payload = decode(value)
  if (!payload || payload.mode === 'stateless') return
  await supabase().from('admin_sessions').update({ revoked: true }).eq('token_hash', tokenHash(payload.token)).eq('revoked', false)
}

export async function verifyAdminSession(value?: string | null, request?: Request) {
  const payload = decode(value)
  if (!payload) return false
  const requestContext = request ?? await currentRequestFromPlatformHost()
  const nonProductionAdminEnv = isNonProductionAdminEnv(requestContext)
  if (payload.environment === 'preview') {
    if (!nonProductionAdminEnv) return false
    const expectedEmail = process.env.ADMIN_EMAIL?.trim().toLowerCase()
    return Boolean(payload.mode === 'stateless' && expectedEmail && payload.email.toLowerCase() === expectedEmail && Date.now() < (payload.expiresAt ?? 0))
  }
  if (nonProductionAdminEnv) return false
  const hash = tokenHash(payload.token)
  const db = supabase()
  const { data: admins, error: adminsError } = await db.from('admin_users').select('email,is_active')
  if (adminsError) return false
  if (admins?.length) {
    if (!admins.some((admin) => admin.is_active && admin.email?.toLowerCase() === payload.email.toLowerCase())) return false
  } else if (payload.email !== process.env.ADMIN_EMAIL?.trim().toLowerCase()) return false
  if (payload.mode === 'stateless') return Date.now() < (payload.expiresAt ?? 0)
  const { data: session, error } = await db.from('admin_sessions').select('id,last_seen_at,revoked').eq('token_hash', hash).maybeSingle()
  if (error || !session || session.revoked) return false
  const lastSeen = Date.parse(session.last_seen_at)
  if (!Number.isFinite(lastSeen) || Date.now() - lastSeen > SESSION_TTL) {
    await db.from('admin_sessions').update({ revoked: true }).eq('id', session.id)
    return false
  }
  const { error: updateError } = await db.from('admin_sessions').update({ last_seen_at: new Date().toISOString() }).eq('id', session.id).eq('revoked', false)
  return !updateError
}

export async function hasAdminSession(request?: Request) { return verifyAdminSession((await cookies()).get(ADMIN_COOKIE)?.value, request) }

export function getAdminSessionMode(value?: string | null): 'stateful' | 'stateless' | null {
  const payload = decode(value)
  if (!payload) return null
  return payload.mode === 'stateless' ? 'stateless' : 'stateful'
}

/** True only for a database-backed admin session. Preview/stateless cookies are rejected. */
export async function hasStatefulAdminSession(request?: Request) {
  const value = (await cookies()).get(ADMIN_COOKIE)?.value
  if (getAdminSessionMode(value) !== 'stateful') return false
  return await verifyAdminSession(value, request)
}
export async function requireAdminSession(request?: Request) { if (!(await hasAdminSession(request))) throw new Error('UNAUTHORIZED') }
export const adminCookieOptions = { httpOnly: true, secure: true, sameSite: 'strict' as const, path: '/', maxAge: 30 * 24 * 60 * 60 }
