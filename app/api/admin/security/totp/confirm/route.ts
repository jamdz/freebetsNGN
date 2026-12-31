import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import { z } from 'zod'
import { verify } from 'otplib'
import { ADMIN_COOKIE, verifyReauthPassword } from '@/lib/admin-auth'
import { ADMIN_TOTP_PENDING_COOKIE, currentAdminIdentity, decryptPendingTotpSecret, encryptTotpSecret, securityDb } from '@/lib/admin-security'
import { requireAdminApi } from '@/lib/admin-api'

const schema = z.object({ code: z.string().regex(/^\d{6}$/), admin_password: z.string().min(1) })
export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const parsed = schema.safeParse(await request.json().catch(() => null))
  if (!parsed.success) return NextResponse.json({ error: 'Enter a valid six-digit code and password' }, { status: 400 })
  const cookieJar = await cookies()
  const { email, tokenHash } = currentAdminIdentity(cookieJar.get(ADMIN_COOKIE)?.value)
  if (!(await verifyReauthPassword(email, parsed.data.admin_password, request))) return NextResponse.json({ error: 'Re-authentication failed' }, { status: 403 })
  const { data: admin, error } = await securityDb().from('admin_users').select('id').eq('email', email).eq('is_active', true).maybeSingle()
  if (error || !admin) return NextResponse.json({ error: 'Two-factor enrollment requires an active admin account' }, { status: 400 })
  const pendingCookie = cookieJar.get(ADMIN_TOTP_PENDING_COOKIE)?.value
  let pending: ReturnType<typeof decryptPendingTotpSecret> | null = null
  try { pending = pendingCookie ? decryptPendingTotpSecret(pendingCookie) : null } catch { pending = null }
  if (!pending || pending.adminId !== admin.id || pending.sessionHash !== tokenHash) return NextResponse.json({ error: 'Start two-factor setup before confirming it' }, { status: 400 })
  let valid = false
  try { valid = (await verify({ secret: pending.secret, token: parsed.data.code, digits: 6, period: 30, epochTolerance: 30 })).valid } catch {}
  if (!valid) return NextResponse.json({ error: 'Invalid authenticator code' }, { status: 400 })
  const { error: updateError } = await securityDb().from('admin_users').update({ totp_secret_ciphertext: encryptTotpSecret(pending.secret) }).eq('id', admin.id)
  if (updateError) return NextResponse.json({ error: 'Unable to enable two-factor authentication' }, { status: 500 })
  const response = NextResponse.json({ ok: true })
  response.cookies.set(ADMIN_TOTP_PENDING_COOKIE, '', { httpOnly: true, secure: true, path: '/', maxAge: 0 })
  return response
}
