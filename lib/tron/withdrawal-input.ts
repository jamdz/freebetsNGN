import { z } from 'zod'
import { MAX_BULK_APPROVE } from './constants'

export { MAX_BULK_APPROVE }

// TRX withdrawal request body: { method: 'tron', amount_ngn, address, confirmed_native_trx: true }
export const tronWithdrawalSchema = z.object({
  method: z.literal('tron'),
  amount_ngn: z.number().int().positive().max(1_000_000_000_000),
  address: z.string().trim().min(1).max(64),
  confirmed_native_trx: z.literal(true),
})

export type TronWithdrawalInput = z.infer<typeof tronWithdrawalSchema>

export function parseTronWithdrawalInput(input: unknown): { ok: true; value: TronWithdrawalInput } | { ok: false; error: string } {
  const raw = input && typeof input === 'object' ? input as Record<string, unknown> : null
  if (!raw) return { ok: false, error: 'Enter a valid TRX withdrawal request.' }
  if (typeof raw.amount_ngn !== 'number' || !Number.isInteger(raw.amount_ngn) || raw.amount_ngn <= 0) {
    return { ok: false, error: 'Enter a whole-naira amount.' }
  }
  if (typeof raw.address !== 'string' || raw.address.trim() === '') {
    return { ok: false, error: 'Enter a valid TRON (TRX) wallet address.' }
  }
  if (raw.confirmed_native_trx !== true) {
    return { ok: false, error: 'Confirm that you are sending native TRX on the TRON network only.' }
  }
  const parsed = tronWithdrawalSchema.safeParse(raw)
  if (!parsed.success) return { ok: false, error: 'Enter a valid TRX withdrawal request.' }
  return { ok: true, value: parsed.data }
}

export function normalizeRejectReason(reason: unknown): { ok: true; reason: string } | { ok: false; error: string } {
  const text = typeof reason === 'string' ? reason.replace(/\s+/g, ' ').trim() : ''
  if (text.length < 3) return { ok: false, error: 'A rejection reason is required (at least 3 characters).' }
  if (text.length > 500) return { ok: false, error: 'Keep the rejection reason under 500 characters.' }
  return { ok: true, reason: text }
}
