import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import test from 'node:test'
import { generate, generateSecret } from 'otplib'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'server-only') return { url: 'data:text/javascript,export%20%7B%7D', shortCircuit: true }
    if (specifier === 'next/headers') {
      return { url: 'data:text/javascript,export%20const%20cookies%3Dasync()%3D%3Eundefined;export%20const%20headers%3Dasync()%3D%3Enew%20Headers()', shortCircuit: true }
    }
    if (specifier.startsWith('@/')) {
      return nextResolve(new URL(`../${specifier.slice(2)}.ts`, import.meta.url).href, context)
    }
    if ((specifier.startsWith('./') || specifier.startsWith('../')) && !/\.[a-z]+$/i.test(specifier) && context.parentURL?.startsWith('file:') && !context.parentURL.includes('/node_modules/')) {
      return nextResolve(`${new URL(specifier, context.parentURL).href}.ts`, context)
    }
    return nextResolve(specifier, context)
  },
})

const guard = await import('../lib/server/tron/guard.ts')
const config = await import('../lib/server/tron/config.ts')
const api = await import('../lib/admin-api.ts')

function setEnv(values) {
  const previous = {}
  for (const [name, value] of Object.entries(values)) {
    previous[name] = process.env[name]
    if (value === undefined) delete process.env[name]
    else process.env[name] = value
  }
  return () => {
    for (const [name, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
  }
}

test('writes require a fresh password and an enrolled, valid TOTP code', async () => {
  const secret = generateSecret()
  const token = await generate({ secret, digits: 6, period: 30 })
  const wrongToken = token === '000000' ? '111111' : '000000'

  const noPassword = await guard.evaluateAdminWrite({ password_ok: false, totp_enrolled: true, totp_secret: secret, totp_code: token })
  assert.equal(noPassword.ok, false)
  assert.equal(noPassword.status, 403)
  assert.equal(noPassword.code, 'password_required')

  const notEnrolled = await guard.evaluateAdminWrite({ password_ok: true, totp_enrolled: false, totp_secret: null, totp_code: token })
  assert.equal(notEnrolled.ok, false)
  assert.equal(notEnrolled.code, 'totp_not_enrolled')
  assert.match(notEnrolled.error, /two-factor authentication is not enrolled/i)
  assert.equal(notEnrolled.error, guard.TOTP_NOT_ENROLLED_MESSAGE)

  const badCode = await guard.evaluateAdminWrite({ password_ok: true, totp_enrolled: true, totp_secret: secret, totp_code: wrongToken })
  assert.equal(badCode.ok, false)
  assert.equal(badCode.code, 'totp_invalid')

  const malformed = await guard.evaluateAdminWrite({ password_ok: true, totp_enrolled: true, totp_secret: secret, totp_code: 'abcdef' })
  assert.equal(malformed.ok, false)
  assert.equal(malformed.code, 'totp_invalid')

  const undecryptable = await guard.evaluateAdminWrite({ password_ok: true, totp_enrolled: true, totp_secret: null, totp_code: token })
  assert.equal(undecryptable.ok, false)
  assert.equal(undecryptable.code, 'totp_unavailable')

  const allowed = await guard.evaluateAdminWrite({ password_ok: true, totp_enrolled: true, totp_secret: secret, totp_code: token })
  assert.deepEqual(allowed, { ok: true })
})

test('mainnet is only allowed on Vercel Production', (t) => {
  t.after(setEnv({ TRON_NETWORK: undefined, VERCEL_ENV: undefined }))

  assert.match(guard.mainnetWriteBlock('mainnet', false), /Production/)
  assert.equal(guard.mainnetWriteBlock('mainnet', true), null)
  assert.equal(guard.mainnetWriteBlock('nile', false), null)

  process.env.TRON_NETWORK = 'mainnet'
  process.env.VERCEL_ENV = 'preview'
  assert.equal(config.getTronNetwork(), 'mainnet')
  assert.equal(config.canUseTronNetwork('mainnet'), false)

  process.env.VERCEL_ENV = 'development'
  assert.equal(config.canUseTronNetwork('mainnet'), false)

  process.env.VERCEL_ENV = 'production'
  assert.equal(config.canUseTronNetwork('mainnet'), true)

  process.env.TRON_NETWORK = 'nile'
  assert.equal(config.canUseTronNetwork('nile'), true)
  assert.equal(config.canUseTronNetwork('mainnet'), false)

  process.env.TRON_NETWORK = 'bogus'
  assert.throws(() => config.getTronNetwork())
})

test('audit redaction strips every wallet secret field name', () => {
  const redacted = api.redactAuditDetails({
    admin_email: 'admin@example.test',
    fingerprint: 'abcdef0123456789',
    private_key: 'SECRET_PRIVATE',
    PrivateKey: 'SECRET_CASE',
    mnemonic: 'SECRET_MNEMONIC',
    seed: 'SECRET_SEED',
    seed_phrase: 'SECRET_SEED_PHRASE',
    passphrase: 'SECRET_PASSPHRASE',
    wif: 'SECRET_WIF',
    signing_key: 'SECRET_SIGNING',
    wallet_key: 'SECRET_WALLET_KEY',
    walletKey: 'SECRET_WALLET_CAMEL',
    key_ciphertext: undefined,
    nested: { wallet_keys: ['SECRET_NESTED'], ok: 1 },
    list: [{ passphrase: 'SECRET_LIST' }],
    mode: 'manual',
  })
  const serialized = JSON.stringify(redacted)
  for (const secret of ['SECRET_PRIVATE', 'SECRET_CASE', 'SECRET_MNEMONIC', 'SECRET_SEED', 'SECRET_SEED_PHRASE', 'SECRET_PASSPHRASE', 'SECRET_WIF', 'SECRET_SIGNING', 'SECRET_WALLET_KEY', 'SECRET_WALLET_CAMEL', 'SECRET_NESTED', 'SECRET_LIST']) {
    assert.equal(serialized.includes(secret), false, `${secret} must be redacted`)
  }
  assert.equal(redacted.private_key, '[REDACTED]')
  assert.equal(redacted.mnemonic, '[REDACTED]')
  assert.equal(redacted.seed, '[REDACTED]')
  assert.equal(redacted.passphrase, '[REDACTED]')
  assert.equal(redacted.wif, '[REDACTED]')
  assert.equal(redacted.signing_key, '[REDACTED]')
  assert.equal(redacted.wallet_key, '[REDACTED]')
  assert.equal(redacted.walletKey, '[REDACTED]')
  assert.deepEqual(redacted.nested, { wallet_keys: '[REDACTED]', ok: 1 })
  assert.deepEqual(redacted.list, [{ passphrase: '[REDACTED]' }])
  assert.equal(redacted.admin_email, 'admin@example.test')
  assert.equal(redacted.fingerprint, 'abcdef0123456789')
  assert.equal(redacted.mode, 'manual')
})
