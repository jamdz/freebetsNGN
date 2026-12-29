import { sha256 } from '@noble/hashes/sha2.js'

// TRON addresses are base58check encoded 21-byte payloads: version byte 0x41 + 20 bytes.
const BASE58_ALPHABET = '123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz'
const BASE58_LOOKUP = new Map<string, number>([...BASE58_ALPHABET].map((char, index) => [char, index]))

// Mirrors lib/tron/constants.ts (kept local so this module has no relative import for the node test runner).
export const TRON_ADDRESS_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
export const TRON_ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'

export function base58Encode(bytes: Uint8Array): string {
  let value = 0n
  for (const byte of bytes) value = value * 256n + BigInt(byte)
  let output = ''
  while (value > 0n) {
    output = BASE58_ALPHABET[Number(value % 58n)] + output
    value /= 58n
  }
  for (const byte of bytes) {
    if (byte !== 0) break
    output = `1${output}`
  }
  return output
}

export function base58Decode(value: string): Uint8Array | null {
  let result = 0n
  for (const char of value) {
    const digit = BASE58_LOOKUP.get(char)
    if (digit === undefined) return null
    result = result * 58n + BigInt(digit)
  }
  const bytes: number[] = []
  while (result > 0n) {
    bytes.unshift(Number(result % 256n))
    result /= 256n
  }
  for (const char of value) {
    if (char !== '1') break
    bytes.unshift(0)
  }
  return Uint8Array.from(bytes)
}

function checksum(payload: Uint8Array): Uint8Array {
  return sha256(sha256(payload)).slice(0, 4)
}

export function tronAddressToBytes(address: string): Uint8Array | null {
  if (!TRON_ADDRESS_PATTERN.test(address)) return null
  const decoded = base58Decode(address)
  if (!decoded || decoded.length !== 25 || decoded[0] !== 0x41) return null
  const payload = decoded.subarray(0, 21)
  const expected = checksum(payload)
  for (let index = 0; index < 4; index += 1) {
    if (decoded[21 + index] !== expected[index]) return null
  }
  return payload
}

export function isValidTronAddress(value: unknown): value is string {
  if (typeof value !== 'string') return false
  return tronAddressToBytes(value) !== null
}

export function isZeroTronAddress(value: string): boolean {
  const payload = tronAddressToBytes(value)
  if (!payload) return true
  return payload.subarray(1).every((byte) => byte === 0)
}

export function encodeTronAddress(publicKeyHash: Uint8Array): string {
  if (publicKeyHash.length !== 20) throw new Error('TRON address needs a 20-byte key hash')
  const payload = new Uint8Array(21)
  payload[0] = 0x41
  payload.set(publicKeyHash, 1)
  const full = new Uint8Array(25)
  full.set(payload)
  full.set(checksum(payload), 21)
  return base58Encode(full)
}

/** Trims and validates a user-entered TRON address. Returns the canonical address or null. */
export function normalizeTronAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return isValidTronAddress(trimmed) ? trimmed : null
}
