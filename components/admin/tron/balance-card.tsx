'use client'

import { Button } from '@/components/ui/button'
import { formatMicro, formatTrx } from '@/lib/tron/amount'
import { formatDate } from './api'
import { TronAlert, TronCard, TronPill } from './card'
import type { BalanceResponse, WalletResponse } from './types'

type Props = {
  wallet: WalletResponse
  balance: BalanceResponse | null
  error: string | null
  onRefresh: () => void
}

export function BalanceCard({ wallet, balance, error, onRefresh }: Props) {
  const configured = wallet.wallet.configured
  const rate = balance?.rate ?? null

  return <TronCard
    title="Wallet balance"
    subtitle="On-chain TRX balance of the payout wallet, valued in USD and NGN at the effective rate."
    action={<Button size="sm" variant="outline" onClick={onRefresh}>Refresh</Button>}
  >
    {!configured ? <p className="text-sm text-muted-foreground">No payout wallet key is stored yet. Balance appears once a key is added.</p>
      : error ? <TronAlert>{error}</TronAlert>
      : !balance ? <div className="h-24 animate-pulse rounded-lg bg-muted" />
      : <>
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          <span className="font-display text-4xl font-bold tabular-nums tracking-tight text-foreground">{balance.balance_trx_sun ? formatTrx(balance.balance_trx_sun) : '—'}</span>
          <span className="text-sm font-semibold text-muted-foreground">TRX</span>
        </div>

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">USD value</p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">{balance.value_usd_micro ? `$${formatMicro(balance.value_usd_micro)}` : '—'}</p>
          </div>
          <div className="rounded-lg border border-border bg-muted/40 p-3">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">NGN value</p>
            <p className="mt-1 font-mono text-lg font-semibold tabular-nums text-foreground">{balance.value_ngn_micro ? `\u20a6${formatMicro(balance.value_ngn_micro)}` : '—'}</p>
          </div>
        </div>

        {balance.low_balance && <div className="mt-3"><TronAlert tone="warning">Balance is below the low-balance alert{balance.low_trx_alert_sun ? ` (${formatTrx(balance.low_trx_alert_sun)} TRX)` : ''}. Top up the wallet before the next payout batch.</TronAlert></div>}

        <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          {rate ? <>
            <TronPill tone={rate.source === 'api' ? 'primary' : 'muted'}>{rate.source === 'api' ? 'API rate' : 'Manual rate'}</TronPill>
            <span className="font-mono tabular-nums text-foreground">1 TRX = {'\u20a6'}{formatMicro(rate.ngn_per_trx_micro)}</span>
            <span className="font-mono tabular-nums">${formatMicro(rate.usd_per_trx_micro)}</span>
            <span>updated {formatDate(rate.at)}</span>
          </> : <span>{balance.rate_error ?? 'Rate unavailable'}</span>}
        </div>
        {rate?.source === 'api' && <p className="mt-1 text-xs text-muted-foreground">API rate age: {rate.age_minutes} min.</p>}
        {balance.rate_error && <div className="mt-3"><TronAlert tone="warning">{balance.rate_error}</TronAlert></div>}
        <p className="mt-auto pt-3 text-[11px] text-muted-foreground">Checked {formatDate(balance.refreshed_at)} · balance cached for 30 seconds</p>
      </>}
  </TronCard>
}
