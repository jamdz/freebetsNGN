import { cookies } from 'next/headers'
import { NextResponse } from 'next/server'
import QRCode from 'qrcode'
import { generateSecret, generateURI } from 'otplib'
import { ADMIN_COOKIE, getAdminEmail, getAdminTokenHash, isNonProductionAdminEnv, verifyReauthPassword } from '@/lib/admin-auth'
import { ADMIN_TOTP_PENDING_COOKIE, ADMIN_TOTP_PENDING_TTL_SECONDS, encryptPendingTotpSecret, securityDb } from '@/lib/admin-security'
import { requireAdminApi } from '@/lib/admin-api'
import { getSiteSettings } from '@/lib/server/site-content'

export async function POST(request: Request) {
  const auth = await requireAdminApi()
  if ('response' in auth) return auth.response
  const body = await request.json().catch(() => ({}))
  const cookie = (await cookies()).get(ADMIN_COOKIE)?.value
  const email = getAdminEmail(cookie)
  if (!email) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (typeof body.admin_password !== 'string' || !(await verifyReauthPassword(email, body.admin_password, request))) return NextResponse.json({ error: 'Re-authentication required' }, { status: 403 })
  const sessionHash = getAdminTokenHash(cookie)
  if (!sessionHash) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { data: admin, error: selectError } = await securityDb().from('admin_users').select('id,totp_secret_ciphertext').eq('email', email).eq('is_active', true).maybeSingle()
  if (selectError || !admin) return NextResponse.json({ error: 'Two-factor enrollment requires an active admin account' }, { status: 400 })
  if (admin.totp_secret_ciphertext) return NextResponse.json({ error: 'Two-factor authentication is already enabled for this account' }, { status: 409 })
  const secret = generateSecret({ length: 20 })
  const { siteName } = await getSiteSettings()
  const otpauthUrl = generateURI({ issuer: siteName, label: email, secret, digits: 6, period: 30 })
  const qrCodeDataUrl = await QRCode.toDataURL(otpauthUrl, { errorCorrectionLevel: 'M', margin: 1, width: 256 })
  const nonProduction = isNonProductionAdminEnv(request)
  const response = NextResponse.json({ otpauthUrl, qrCodeDataUrl })
  response.cookies.set(ADMIN_TOTP_PENDING_COOKIE, encryptPendingTotpSecret(secret, admin.id, sessionHash), {
    httpOnly: true,
    secure: true,
    path: '/',
    maxAge: ADMIN_TOTP_PENDING_TTL_SECONDS,
    sameSite: nonProduction ? 'none' : 'strict',
    ...(nonProduction ? { partitioned: true } : {}),
  })
  return response
}
