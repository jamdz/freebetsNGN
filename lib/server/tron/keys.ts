import 'server-only'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js'
import { encodeTronAddress } from '@/lib/tron/address'

const CIPHER_VERSION = 'v1'
const AAD = Buffer.from('tron_payout_wallet')

function encryptionKey(): Buffer {
  const raw = process.env.WALLET_ENCRYPTION_KEY?.trim()
  if (!raw) throw new Error('WALLET_ENCRYPTION_KEY is not configured')
  const key = /^[0-9a-fA-F]{64}$/.test(raw) ? Buffer.from(raw, 'hex') : Buffer.from(raw, 'base64')
  if (key.length !== 32) throw new Error('WALLET_ENCRYPTION_KEY must decode to 32 bytes')
  return key
}

/** Accepts a 64-char hex private key (0x optional) and returns it lower-cased, or null if it is not a valid secp256k1 key. */
export function normalizePrivateKey(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim().replace(/^0x/i, '')
  if (!/^[0-9a-fA-F]{64}$/.test(trimmed)) return null
  const normalized = trimmed.toLowerCase()
  try {
    const bytes = hexToBytes(normalized)
    if (bytes.every((byte) => byte === 0)) return null
    secp256k1.getPublicKey(bytes)
  } catch {
    return null
  }
  return normalized
}

export function tronAddressFromPrivateKey(privateKeyHex: string): string {
  const publicKey = secp256k1.getPublicKey(hexToBytes(privateKeyHex), false)
  const hash = keccak_256(publicKey.subarray(1))
  return encodeTronAddress(hash.subarray(-20))
}

export function encryptWalletKey(privateKeyHex: string): string {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', encryptionKey(), iv)
  cipher.setAAD(AAD)
  const ciphertext = Buffer.concat([cipher.update(privateKeyHex, 'utf8'), cipher.final()])
  return `${CIPHER_VERSION}.${Buffer.concat([iv, cipher.getAuthTag(), ciphertext]).toString('base64')}`
}

export function decryptWalletKey(payload: string): string {
  const [version, body] = payload.split('.')
  if (version !== CIPHER_VERSION || !body) throw new Error('Unsupported wallet key format')
  const bytes = Buffer.from(body, 'base64')
  if (bytes.length < 29) throw new Error('Invalid wallet key payload')
  const decipher = createDecipheriv('aes-256-gcm', encryptionKey(), bytes.subarray(0, 12))
  decipher.setAAD(AAD)
  decipher.setAuthTag(bytes.subarray(12, 28))
  const plaintext = Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString('utf8')
  const normalized = normalizePrivateKey(plaintext)
  if (!normalized) throw new Error('Stored wallet key is invalid')
  return normalized
}

/** Signs a TRON transaction: ECDSA over the txID digest, 65-byte r||s||v signature with v = 27 + recovery id. */
export function signTronTransaction(unsigned: { txID: string; raw_data_hex: string }, privateKeyHex: string): string {
  const digest = sha256(hexToBytes(unsigned.raw_data_hex))
  if (bytesToHex(digest) !== unsigned.txID.toLowerCase()) throw new Error('TRON transaction digest mismatch')
  const recovered = secp256k1.sign(digest, hexToBytes(privateKeyHex), { prehash: false, format: 'recovered' })
  if (recovered[0] > 1) throw new Error('Unexpected signature recovery id')
  const signature = new Uint8Array(65)
  signature.set(recovered.subarray(1), 0)
  signature[64] = 27 + recovered[0]
  return bytesToHex(signature)
}
