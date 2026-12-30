// Named-argument builders for the live withdrawal RPCs. The live Postgres signatures are
//   create_withdrawal(p_user_id, p_method, p_amount, p_network, p_phone, p_bank_name,
//                     p_account_number, p_account_name, p_name_match, p_idempotency_key)
//   admin_update_withdrawal(p_withdrawal_id, p_action, p_reference, p_reason, p_admin)
// A wrong argument name fails PostgREST lookup instead of reaching the function, so the
// callers share these builders and tests/withdrawal-rpc-params.test.mjs pins the names.

export type CreateWithdrawalMethod = 'airtime' | 'bank' | 'tron'

export type CreateWithdrawalInput = {
  userId: string
  method: CreateWithdrawalMethod
  amount: number
  network?: string | null
  phoneNumber?: string | null
  bankName?: string | null
  accountNumber?: string | null
  accountName?: string | null
  nameMatch?: boolean | null
  idempotencyKey: string
}

export function createWithdrawalParams(input: CreateWithdrawalInput) {
  return {
    p_user_id: input.userId,
    p_method: input.method,
    p_amount: input.amount,
    p_network: input.network ?? null,
    p_phone: input.phoneNumber ?? null,
    p_bank_name: input.bankName ?? null,
    p_account_number: input.accountNumber ?? null,
    p_account_name: input.accountName ?? null,
    p_name_match: input.nameMatch ?? false,
    p_idempotency_key: input.idempotencyKey,
  }
}

export type AdminWithdrawalAction = 'approve' | 'processing' | 'mark_sent' | 'fail' | 'hold' | 'retry' | 'reject'

export type AdminUpdateWithdrawalInput = {
  withdrawalId: string
  action: AdminWithdrawalAction
  reference?: string | null
  reason?: string | null
  admin?: string | null
}

export function adminUpdateWithdrawalParams(input: AdminUpdateWithdrawalInput) {
  return {
    p_withdrawal_id: input.withdrawalId,
    p_action: input.action,
    p_reference: input.reference ?? null,
    p_reason: input.reason ?? null,
    p_admin: input.admin ?? null,
  }
}
