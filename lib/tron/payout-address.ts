import { TronWeb } from 'tronweb'
import { isZeroTronAddress, isValidTronAddress } from './address'

// Server-side validation used before a TRX payout is accepted.
// TronWeb.isAddress also accepts 41-prefixed hex, so the T-address prefix is checked separately.

export type TronAddressFormatFailure = 'missing' | 'invalid' | 'wrong_prefix' | 'zero'

export type TronAddressFormatResult =
  | { ok: true; address: string }
  | { ok: false; code: TronAddressFormatFailure; error: string }

export function validateTronAddressFormat(raw: unknown): TronAddressFormatResult {
  if (typeof raw !== 'string' || raw.trim() === '') {
    return { ok: false, code: 'missing', error: 'Enter a valid TRON (TRX) wallet address.' }
  }
  const address = raw.trim()
  if (!TronWeb.isAddress(address)) {
    return { ok: false, code: 'invalid', error: 'Enter a valid TRON (TRX) wallet address.' }
  }
  if (!address.startsWith('T')) {
    return { ok: false, code: 'wrong_prefix', error: 'TRON (TRX) addresses start with T.' }
  }
  if (!isValidTronAddress(address)) {
    return { ok: false, code: 'invalid', error: 'Enter a valid TRON (TRX) wallet address.' }
  }
  if (isZeroTronAddress(address)) {
    return { ok: false, code: 'zero', error: 'This wallet address cannot receive payouts.' }
  }
  return { ok: true, address }
}

export type TronAddressPolicyFailure = 'payout_wallet' | 'blocklisted' | 'contract'

export type TronAddressPolicy = {
  payoutWalletAddress: string | null
  blocklisted: boolean
  isContract: boolean
}

export function checkTronAddressPolicy(
  address: string,
  policy: TronAddressPolicy,
): { ok: true } | { ok: false; code: TronAddressPolicyFailure; error: string } {
  if (policy.payoutWalletAddress && address === policy.payoutWalletAddress) {
    return { ok: false, code: 'payout_wallet', error: 'You cannot withdraw to the payout wallet address.' }
  }
  if (policy.blocklisted) {
    return { ok: false, code: 'blocklisted', error: 'This wallet address cannot be used for payouts.' }
  }
  if (policy.isContract) {
    return { ok: false, code: 'contract', error: 'Smart-contract addresses cannot receive TRX payouts.' }
  }
  return { ok: true }
}
