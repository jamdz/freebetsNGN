// Cron authorization shared by the TRX payout cron route and its tests.
// Vercel cron sends `Authorization: Bearer <CRON_SECRET>`; anything else is rejected.

export function cronAuthorized(authorization: string | null | undefined, secret: string | undefined): boolean {
  const expected = typeof secret === 'string' ? secret.trim() : ''
  if (!expected) return false
  if (typeof authorization !== 'string') return false
  if (!authorization.startsWith('Bearer ')) return false
  const token = authorization.slice('Bearer '.length).trim()
  if (token.length !== expected.length) return false
  let difference = 0
  for (let index = 0; index < token.length; index += 1) {
    difference |= token.charCodeAt(index) ^ expected.charCodeAt(index)
  }
  return difference === 0
}
