// Client-safe TRON constants (no crypto imports).
export const TRON_ADDRESS_PATTERN = /^T[1-9A-HJ-NP-Za-km-z]{33}$/
// The TRON zero/burn address: every payout sent there is unrecoverable.
export const TRON_ZERO_ADDRESS = 'T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb'
// Maximum number of payouts an admin can approve in one bulk action.
export const MAX_BULK_APPROVE = 50
