import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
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

const crypto = await import('../lib/server/wallet-crypto.ts')
const wallet = await import('../lib/server/tron/wallet.ts')
const keys = await import('../lib/server/tron/keys.ts')
const { normalizePrivateKey, signTronTransaction, tronAddressFromPrivateKey } = keys

const TEST_KEY = '1f'.repeat(32)
const ADDRESS = tronAddressFromPrivateKey(TEST_KEY)

function withEnv(values) {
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

function fakeWalletDb(row) {
  return { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }
}

const validKeyB64 = randomBytes(32).toString('base64')

test('AES-256-GCM vault round-trips a private key and uses a random IV', (t) => {
  t.after(withEnv({ WALLET_ENCRYPTION_KEY: validKeyB64 }))
  const aad = crypto.walletRowAad(true)
  const first = crypto.encryptWalletSecret(TEST_KEY, aad)
  const second = crypto.encryptWalletSecret(TEST_KEY, aad)
  assert.match(first, /^v1\./)
  assert.notEqual(first, second, 'each encryption must use a fresh random IV')
  assert.equal(first.includes(TEST_KEY), false, 'ciphertext must not contain the plaintext key')
  assert.equal(crypto.decryptWalletSecret(first, aad), TEST_KEY)
  assert.equal(crypto.decryptWalletSecret(second, aad), TEST_KEY)
})

test('vault detects tampering with ciphertext, tag, IV, AAD and key', (t) => {
  t.after(withEnv({ WALLET_ENCRYPTION_KEY: validKeyB64 }))
  const aad = crypto.walletRowAad(true)
  const payload = crypto.encryptWalletSecret(TEST_KEY, aad)

  const bytes = Buffer.from(payload.slice(3), 'base64')
  for (const index of [0, 11, 12, 27, bytes.length - 1]) {
    const tampered = Buffer.from(bytes)
    tampered[index] ^= 0x01
    assert.throws(() => crypto.decryptWalletSecret(`v1.${tampered.toString('base64')}`, aad), 'tampered payload must fail authentication')
  }

  // AAD is bound to the wallet row id, so the ciphertext cannot be replayed under another row.
  assert.throws(() => crypto.decryptWalletSecret(payload, crypto.walletRowAad(false)))
  assert.throws(() => crypto.decryptWalletSecret(payload, Buffer.from('other-table')))

  // A different encryption key cannot open it.
  const restore = withEnv({ WALLET_ENCRYPTION_KEY: randomBytes(32).toString('base64') })
  t.after(restore)
  assert.throws(() => crypto.decryptWalletSecret(payload, aad))
})

test('vault refuses to run without a valid WALLET_ENCRYPTION_KEY (no fallback)', (t) => {
  const restore = withEnv({
    WALLET_ENCRYPTION_KEY: undefined,
    INTEGRATION_ENCRYPTION_KEY: randomBytes(32).toString('base64'),
    ADMIN_SESSION_SECRET: 'a'.repeat(40),
  })
  t.after(restore)
  assert.equal(crypto.isWalletEncryptionConfigured(), false)
  assert.throws(() => crypto.encryptWalletSecret(TEST_KEY, crypto.walletRowAad(true)), /WALLET_ENCRYPTION_KEY is not configured/)
  assert.throws(
    () => crypto.decryptWalletSecret(`v1.${Buffer.alloc(48, 7).toString('base64')}`, crypto.walletRowAad(true)),
    /WALLET_ENCRYPTION_KEY is not configured/,
  )

  // Hex is not accepted: the key must be base64 for exactly 32 bytes.
  process.env.WALLET_ENCRYPTION_KEY = randomBytes(32).toString('hex')
  assert.equal(crypto.isWalletEncryptionConfigured(), false)
  assert.throws(() => crypto.encryptWalletSecret(TEST_KEY, crypto.walletRowAad(true)), /base64/)

  process.env.WALLET_ENCRYPTION_KEY = randomBytes(16).toString('base64')
  assert.equal(crypto.isWalletEncryptionConfigured(), false)
  assert.throws(() => crypto.encryptWalletSecret(TEST_KEY, crypto.walletRowAad(true)), /base64/)
})

test('public wallet view never exposes ciphertext or key material', (t) => {
  t.after(withEnv({ WALLET_ENCRYPTION_KEY: validKeyB64 }))
  const ciphertext = crypto.encryptWalletSecret(TEST_KEY, crypto.walletRowAad(true))
  const view = wallet.toPublicWallet({
    id: true, address: ADDRESS, key_ciphertext: ciphertext, key_version: 1,
    fingerprint: crypto.walletFingerprint(ADDRESS), network: 'nile', updated_by: 'admin@example.test', updated_at: '2026-12-31T00:00:00.000Z',
  })
  assert.equal(view.configured, true)
  assert.equal(view.address, ADDRESS)
  assert.equal(view.key_set, true)
  const serialized = JSON.stringify(view)
  assert.equal(serialized.includes(ciphertext), false)
  assert.equal(serialized.includes(TEST_KEY), false)
  assert.equal('key_ciphertext' in view, false)
  assert.deepEqual(wallet.toPublicWallet(null), wallet.EMPTY_TRON_WALLET)
  assert.deepEqual(wallet.toPublicWallet({ address: ADDRESS, network: 'nile' }), wallet.EMPTY_TRON_WALLET)
})

test('signer decrypts only inside the signing function and never returns the key', async (t) => {
  t.after(withEnv({ WALLET_ENCRYPTION_KEY: validKeyB64 }))
  const rawHex = 'aabbccdd'
  const unsigned = { txID: createHash('sha256').update(Buffer.from(rawHex, 'hex')).digest('hex'), raw_data_hex: rawHex }
  const ciphertext = crypto.encryptWalletSecret(TEST_KEY, crypto.walletRowAad(true))
  const row = { address: ADDRESS, key_ciphertext: ciphertext, key_version: 1, network: 'nile' }

  const result = await wallet.signTronTransactionWithWallet(fakeWalletDb(row), { network: 'nile', unsigned })
  assert.equal(result.ok, true)
  assert.equal(result.address, ADDRESS)
  assert.equal(result.signature, signTronTransaction(unsigned, TEST_KEY))
  const serialized = JSON.stringify(result)
  assert.equal(serialized.includes(TEST_KEY), false)
  assert.equal(serialized.includes(ciphertext), false)

  // A row from another network is refused before any decryption.
  const wrongNetwork = await wallet.signTronTransactionWithWallet(fakeWalletDb(row), { network: 'mainnet', unsigned })
  assert.equal(wrongNetwork.ok, false)
  assert.equal(wrongNetwork.code, 'wallet_network')

  // A tampered ciphertext fails closed and the error never leaks the key.
  const bytes = Buffer.from(ciphertext.slice(3), 'base64')
  bytes[bytes.length - 1] ^= 0xff
  const tampered = await wallet.signTronTransactionWithWallet(fakeWalletDb({ ...row, key_ciphertext: `v1.${bytes.toString('base64')}` }), { network: 'nile', unsigned })
  assert.equal(tampered.ok, false)
  assert.equal(tampered.code, 'wallet_key')
  assert.equal(tampered.error.includes(TEST_KEY), false)
  assert.equal(tampered.error.includes('v1.'), false)

  // A key that does not match the stored address is refused.
  const otherKey = '2a'.repeat(32)
  const mismatch = await wallet.signTronTransactionWithWallet(
    fakeWalletDb({ ...row, key_ciphertext: crypto.encryptWalletSecret(otherKey, crypto.walletRowAad(true)) }),
    { network: 'nile', unsigned },
  )
  assert.equal(mismatch.ok, false)
  assert.equal(mismatch.code, 'wallet_key')
  assert.equal(mismatch.error.includes(otherKey), false)
})

test('private key normalization rejects junk without echoing it', () => {
  assert.equal(normalizePrivateKey('not-a-key'), null)
  assert.equal(normalizePrivateKey(`0x${TEST_KEY}`.toUpperCase().replace('0X', '0x')), TEST_KEY)
  assert.equal(normalizePrivateKey('00'.repeat(32)), null)
})
