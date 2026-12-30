import 'server-only'
import type { createAdminClient } from '@/lib/supabase/admin'
import {
  decryptWalletSecret,
  encryptWalletSecret,
  isWalletEncryptionConfigured,
  WALLET_KEY_VERSION,
  walletFingerprint,
  walletRowAad,
} from '@/lib/server/wallet-crypto'
import { normalizePrivateKey, signTronTransaction, tronAddressFromPrivateKey } from './keys'
import type { TronNetwork } from './config'

type Db = ReturnType<typeof createAdminClient>

const WALLET_ROW_ID = true

export type PublicTronWallet = {
  configured: boolean
  address: string | null
  fingerprint: string | null
  key_set: boolean
  key_version: number | null
  network: TronNetwork | null
  updated_at: string | null
  updated_by: string | null
}

export const EMPTY_TRON_WALLET: PublicTronWallet = {
  configured: false,
  address: null,
  fingerprint: null,
  key_set: false,
  key_version: null,
  network: null,
  updated_at: null,
  updated_by: null,
}

type WalletRow = {
  id: boolean
  address: string
  key_ciphertext: string
  key_version: number
  fingerprint: string
  network: TronNetwork
  updated_by: string | null
  updated_at: string
}

/** Public view of the vault row. The ciphertext and key are never part of it. */
export function toPublicWallet(row: Partial<WalletRow> | null | undefined): PublicTronWallet {
  if (!row || !row.address || !row.key_ciphertext) return EMPTY_TRON_WALLET
  return {
    configured: true,
    address: row.address,
    fingerprint: row.fingerprint ?? walletFingerprint(row.address),
    key_set: true,
    key_version: row.key_version ?? WALLET_KEY_VERSION,
    network: row.network ?? null,
    updated_at: row.updated_at ?? null,
    updated_by: row.updated_by ?? null,
  }
}

export async function getPublicWallet(db: Db): Promise<PublicTronWallet> {
  const { data, error } = await db
    .from('tron_payout_wallet')
    .select('id,address,key_ciphertext,key_version,fingerprint,network,updated_by,updated_at')
    .eq('id', WALLET_ROW_ID)
    .maybeSingle()
  if (error) throw new Error('Unable to load the payout wallet vault')
  return toPublicWallet(data as Partial<WalletRow> | null)
}

export type SetWalletResult =
  | { ok: true; wallet: PublicTronWallet; replaced: boolean }
  | { ok: false; code: 'invalid_key' | 'not_configured' | 'storage'; error: string }

/** Validates a private key, derives its address, encrypts it with AAD = row id and stores it. */
export async function setWalletKey(input: { db: Db; privateKey: unknown; network: TronNetwork; actor: string }): Promise<SetWalletResult> {
  if (!isWalletEncryptionConfigured()) {
    return {
      ok: false,
      code: 'not_configured',
      error: 'Wallet encryption is not configured. Set WALLET_ENCRYPTION_KEY (base64, 32 bytes) before storing a key.',
    }
  }
  const normalized = normalizePrivateKey(input.privateKey)
  if (!normalized) return { ok: false, code: 'invalid_key', error: 'Enter a valid TRON private key (64 hex characters).' }

  let address: string
  let ciphertext: string
  try {
    address = tronAddressFromPrivateKey(normalized)
    ciphertext = encryptWalletSecret(normalized, walletRowAad(WALLET_ROW_ID))
  } catch {
    return { ok: false, code: 'storage', error: 'The wallet key could not be encrypted. Check WALLET_ENCRYPTION_KEY.' }
  }

  const { data: existing, error: existingError } = await input.db
    .from('tron_payout_wallet')
    .select('address')
    .eq('id', WALLET_ROW_ID)
    .maybeSingle()
  if (existingError) return { ok: false, code: 'storage', error: 'Unable to read the payout wallet. Is the wallet vault migration applied?' }

  const now = new Date().toISOString()
  const { data, error } = await input.db
    .from('tron_payout_wallet')
    .upsert({
      id: WALLET_ROW_ID,
      network: input.network,
      address,
      key_ciphertext: ciphertext,
      key_version: WALLET_KEY_VERSION,
      fingerprint: walletFingerprint(address),
      updated_at: now,
      updated_by: input.actor.trim().slice(0, 120) || 'admin',
    }, { onConflict: 'id' })
    .select('id,address,key_ciphertext,key_version,fingerprint,network,updated_by,updated_at')
    .single()
  if (error || !data) return { ok: false, code: 'storage', error: 'Unable to save the payout wallet. Is the wallet vault migration applied?' }
  return { ok: true, wallet: toPublicWallet(data as Partial<WalletRow>), replaced: Boolean(existing?.address) }
}

export type WalletSignResult =
  | { ok: true; signature: string; address: string }
  | { ok: false; code: string; error: string }

/**
 * Signs a TRX transaction with the vaulted wallet key. The key is decrypted inside this function
 * only — it is never returned, cached or logged.
 */
export async function signTronTransactionWithWallet(
  db: Db,
  input: { network: TronNetwork; unsigned: { txID: string; raw_data_hex: string } },
): Promise<WalletSignResult> {
  const { data, error } = await db
    .from('tron_payout_wallet')
    .select('address,key_ciphertext,key_version,network')
    .eq('id', WALLET_ROW_ID)
    .maybeSingle()
  if (error) return { ok: false, code: 'db', error: 'Unable to load the payout wallet.' }
  if (!data) return { ok: false, code: 'wallet_missing', error: 'The TRON payout wallet is not configured.' }

  const row = data as Pick<WalletRow, 'address' | 'key_ciphertext' | 'key_version' | 'network'>
  if (row.network !== input.network) {
    return { ok: false, code: 'wallet_network', error: `The saved payout wallet is for ${row.network}, but this deployment pays on ${input.network}.` }
  }
  if ((row.key_version ?? WALLET_KEY_VERSION) !== WALLET_KEY_VERSION) {
    return { ok: false, code: 'wallet_key_version', error: 'The saved payout wallet key uses an unsupported version. Re-enter the wallet key in TRX Payouts.' }
  }

  let privateKey: string
  try {
    privateKey = decryptWalletSecret(row.key_ciphertext, walletRowAad(WALLET_ROW_ID))
  } catch {
    return { ok: false, code: 'wallet_key', error: 'The saved payout wallet key could not be decrypted. Re-enter the wallet key in TRX Payouts.' }
  }

  try {
    if (tronAddressFromPrivateKey(privateKey) !== row.address) {
      return { ok: false, code: 'wallet_key', error: 'The saved payout wallet key does not match its address. Re-enter the wallet key in TRX Payouts.' }
    }
    return { ok: true, signature: signTronTransaction(input.unsigned, privateKey), address: row.address }
  } catch {
    return { ok: false, code: 'wallet_key', error: 'The saved payout wallet key could not sign this transaction. Re-enter the wallet key in TRX Payouts.' }
  }
}
