import 'server-only'
import { secp256k1 } from '@noble/curves/secp256k1.js'
import { keccak_256 } from '@noble/hashes/sha3.js'
import { sha256 } from '@noble/hashes/sha2.js'
import { bytesToHex, hexToBytes } from '@noble/curves/utils.js'
import { encodeTronAddress } from '@/lib/tron/address'

// Pure key math only. Storage, encryption and decryption live in lib/server/tron/wallet.ts.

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
