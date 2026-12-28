export type WalletSummary = {
  available: number
  availablePromo: number
  pending: number
  byType: Record<string, number>
}

function toAmount(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) ? parsed : null
}

export function parseWalletSummary(data: unknown): WalletSummary | null {
  const row = Array.isArray(data) ? data[0] : data
  if (!row || typeof row !== 'object') return null
  const source = row as Record<string, unknown>
  const available = toAmount(source.available) ?? toAmount(source.available_cash) ?? toAmount(source.total_available)
  if (available === null) return null
  const byTypeSource = source.by_type && typeof source.by_type === 'object' ? (source.by_type as Record<string, unknown>) : {}
  const byType = Object.fromEntries(Object.entries(byTypeSource).map(([key, value]) => [key, toAmount(value) ?? 0]))
  return {
    available,
    availablePromo: toAmount(source.available_promo) ?? 0,
    pending: toAmount(source.pending) ?? 0,
    byType,
  }
}
