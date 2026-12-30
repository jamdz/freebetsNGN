import 'server-only'
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto'

// AES-256-GCM vault for the TRX payout wallet key. The key comes only from
// WALLET_ENCRYPTION_KEY (base64, exactly 32 bytes); there is no fallback secret.

export const WALLET_KEY_VERSION = 1
const KEY_BYTES = 32
const IV_BYTES = 12
const TAG_BYTES = 16
const PAYLOAD_VERSION = 'v1'

function walletEncryptionKey(): Buffer {
  const raw = process.env.WALLET_ENCRYPTION_KEY?.trim()
  if (!raw) throw new Error('WALLET_ENCRYPTION_KEY is not configured')
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) {
    throw new Error('WALLET_ENCRYPTION_KEY must be base64-encoded 32 bytes')
  }
  const key = Buffer.from(raw, 'base64')
  if (key.length !== KEY_BYTES || key.toString('base64') !== raw) {
    throw new Error('WALLET_ENCRYPTION_KEY must be base64-encoded 32 bytes')
  }
  return key
}

export function isWalletEncryptionConfigured(): boolean {
  try {
    walletEncryptionKey()
    return true
  } catch {
    return false
  }
}

/** AAD binds a ciphertext to its table row. The wallet vault is a single row whose id is `true`. */
export function walletRowAad(rowId: boolean | string = true): Buffer {
  return Buffer.from(`tron_payout_wallet:${String(rowId)}`, 'utf8')
}

export function encryptWalletSecret(plaintext: string, aad: Buffer, keyVersion = WALLET_KEY_VERSION): string {
  if (keyVersion !== WALLET_KEY_VERSION) throw new Error('Unsupported wallet key version')
  if (!plaintext) throw new Error('Nothing to encrypt')
  const iv = randomBytes(IV_BYTES)
  const cipher = createCipheriv('aes-256-gcm', walletEncryptionKey(), iv)
  cipher.setAAD(aad)
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()])
  return `${PAYLOAD_VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}`
}

export function decryptWalletSecret(payload: string, aad: Buffer): string {
  const [version, body, extra] = typeof payload === 'string' ? payload.split('.') : []
  if (version !== PAYLOAD_VERSION || !body || extra) throw new Error('Unsupported wallet key format')
  const bytes = Buffer.from(body, 'base64')
  if (bytes.length <= IV_BYTES + TAG_BYTES) throw new Error('Invalid wallet key payload')
  const decipher = createDecipheriv('aes-256-gcm', walletEncryptionKey(), bytes.subarray(0, IV_BYTES))
  decipher.setAAD(aad)
  decipher.setAuthTag(bytes.subarray(IV_BYTES, IV_BYTES + TAG_BYTES))
  return Buffer.concat([decipher.update(bytes.subarray(IV_BYTES + TAG_BYTES)), decipher.final()]).toString('utf8')
}

/** Short, non-reversible identifier for the payout wallet (derived from the public address only). */
export function walletFingerprint(address: string): string {
  return createHash('sha256').update(`tron_payout_wallet:${address}`).digest('hex').slice(0, 16)
}
