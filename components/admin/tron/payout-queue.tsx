'use client'

import { useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { AdminPasswordDialog } from '@/components/admin/admin-password-dialog'
import { formatNaira } from '@/lib/format'
import { formatMicro, formatTrx, shortenTronAddress } from '@/lib/tron/amount'
import { formatDate, sendAdminJson } from './api'
import { TronCard, TronAlert } from './card'
import type { Overview, TronItem } from './types'

const statusTone: Record<string, string> = {
  awaiting_approval: 'bg-muted text-foreground border-border',
  manual_review: 'bg-primary/10 text-foreground border-primary/40',
  approved: 'bg-primary/10 text-primary border-primary/40',
  sending: 'bg-muted text-foreground border-border',
  sent: 'bg-primary/10 text-primary border-primary/40',
  failed: 'bg-destructive/10 text-destructive border-destructive/40',
  cancelled: 'bg-muted text-muted-foreground border-border',
}

const reviewLabels: Record<string, string> = {
  new_address: 'New wallet address for this user',
  above_review_threshold: 'Above the manual review threshold',
  rate_deviation: 'Rate moved beyond the allowed deviation',
  rate_unavailable: 'TRX rate was unavailable at send time',
  amount_out_of_range: 'TRX amount is outside the allowed range',
}

function explorerUrl(network: string, txid: string) {
  return network === 'mainnet' ? `https://tronscan.org/#/transaction/${txid}` : `https://nile.tronscan.org/#/transaction/${txid}`
}

type ConfirmRequest = { title: string; description: string; confirmLabel: string; run: (password: string) => Promise<void> }

type Props = {
  data: Overview
  paused: boolean
  onChanged: (message: string) => Promise<void>
}

export function PayoutQueue({ data, paused, onChanged }: Props) {
  const [pending, setPending] = useState<ConfirmRequest | null>(null)

  const act = (request: ConfirmRequest) => setPending(request)

  const approve = (item: TronItem) => act({
    title: 'Approve TRX payout',
    description: `Approve ${formatNaira(item.amount_naira ?? 0)} for TRX payout to ${shortenTronAddress(item.address)}. You still send it as a separate step.`,
    confirmLabel: 'Approve',
    run: async (password) => {
      await sendAdminJson(`/api/admin/withdrawals/${item.withdrawal_id}/action`, 'POST', { action: 'approve', admin_password: password })
      await onChanged(`Withdrawal ${item.reference ?? ''} approved. It is ready to send.`)
    },
  })

  const confirmReview = (item: TronItem) => act({
    title: 'Confirm manual review',
    description: `${reviewLabels[item.review_reason ?? ''] ?? 'Manual review required'}. Confirming lets this payout continue.`,
    confirmLabel: 'Confirm review',
    run: async (password) => {
      await sendAdminJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', { action: 'confirm', admin_password: password })
      await onChanged(item.withdrawal_status === 'approved' ? 'Review confirmed. You can send the TRX now.' : 'Review confirmed. Approve the withdrawal next.')
    },
  })

  const send = (item: TronItem, title: string) => act({
    title,
    description: `Broadcast ${item.final_trx_sun ? formatTrx(item.final_trx_sun) : 'the quoted'} TRX to ${shortenTronAddress(item.address)}. The exact signed transaction is reused if a retry is needed.`,
    confirmLabel: 'Send TRX',
    run: async (password) => {
      const result = await sendAdminJson<{ result: { status: string; txid?: string; message?: string } }>(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', { action: 'send', admin_password: password })
      const r = result.result
      if (r.status === 'sent') await onChanged(`TRX sent. TxID ${r.txid ?? ''}`)
      else await onChanged(r.message ?? 'Broadcast submitted; waiting for confirmation.')
    },
  })

  const reject = (item: TronItem) => {
    const reason = window.prompt('Rejection reason (min 3 characters)')
    if (!reason || reason.trim().length < 3) return
    act({
      title: 'Reject TRX withdrawal',
      description: 'The amount is returned to the user balance. This cannot be undone.',
      confirmLabel: 'Reject',
      run: async (password) => {
        await sendAdminJson(`/api/admin/withdrawals/${item.withdrawal_id}/action`, 'POST', { action: 'reject', reason: reason.trim(), admin_password: password })
        await onChanged('Withdrawal rejected and refunded.')
      },
    })
  }

  return <TronCard title="TRX payout queue" subtitle="New addresses, large amounts and large rate moves wait here for manual review.">
    {paused && <div className="mb-3"><TronAlert tone="warning">The kill switch is on. Sends are blocked until payouts are resumed.</TronAlert></div>}
    {data.items.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">No TRX payouts yet.</p> : <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[960px] text-left text-sm">
        <thead><tr className="border-b border-border text-xs text-muted-foreground">
          <th className="p-3">Requested</th><th className="p-3">User</th><th className="p-3">Amount</th><th className="p-3">TRX</th><th className="p-3">Wallet</th><th className="p-3">Status</th><th className="p-3">Actions</th>
        </tr></thead>
        <tbody>
          {data.items.map((item) => {
            const status = item.status
            const withdrawalStatus = item.withdrawal_status ?? ''
            const estimate = item.estimate_trx_sun ? formatTrx(item.estimate_trx_sun) : null
            const finalTrx = item.final_trx_sun ? formatTrx(item.final_trx_sun) : null
            const canReject = withdrawalStatus !== 'sent' && withdrawalStatus !== 'rejected' && status !== 'cancelled' && status !== 'sent'
            return <tr key={item.id} className="border-b border-border align-top">
              <td className="p-3 text-xs text-muted-foreground">{formatDate(item.created_at)}<br />{item.reference ?? '—'}</td>
              <td className="p-3">{item.user?.nickname ?? item.user?.email ?? '—'}</td>
              <td className="p-3">{formatNaira(item.amount_naira ?? 0)}{item.fee_naira ? <span className="block text-xs text-muted-foreground">fee {formatNaira(item.fee_naira)}</span> : null}</td>
              <td className="p-3">
                {status === 'sent' || status === 'sending' || status === 'failed'
                  ? <span className="font-semibold">{finalTrx ?? estimate ?? '—'}{finalTrx || estimate ? ' TRX' : ''}</span>
                  : estimate
                    ? <span className={status === 'manual_review' ? 'text-xs text-muted-foreground' : 'font-semibold'}>≈ {estimate} TRX</span>
                    : finalTrx
                      ? <span className="font-semibold">{finalTrx} TRX</span>
                      : <span className="text-muted-foreground">—</span>}
                {finalTrx && estimate && finalTrx !== estimate && status !== 'sent' && status !== 'sending' && status !== 'failed'
                  ? <span className="block text-xs text-muted-foreground">Latest quote: {finalTrx} TRX</span>
                  : null}
                {item.final_ngn_per_trx_micro ? <span className="block text-xs text-muted-foreground">@ {'\u20a6'}{formatMicro(item.final_ngn_per_trx_micro)}</span> : null}
              </td>
              <td className="p-3">
                <span className="font-mono text-xs" title={item.address}>{shortenTronAddress(item.address)}</span>
                {item.is_new_address && <Badge className="ml-1 border-primary/40 bg-primary/10 text-[10px] text-foreground">NEW</Badge>}
                {!item.payable_here && <span className="block text-[11px] text-destructive">Not payable on this deployment ({item.network})</span>}
              </td>
              <td className="p-3">
                <Badge className={`border ${statusTone[status] ?? ''}`}>{status.replaceAll('_', ' ')}</Badge>
                {item.review_reason && <p className="mt-1 max-w-52 text-xs text-foreground">{reviewLabels[item.review_reason] ?? item.review_reason}</p>}
                {item.last_error && <p className="mt-1 max-w-52 text-xs text-destructive" title={item.last_error}>{item.last_error}</p>}
                {item.txid && <a className="mt-1 block font-mono text-[11px] text-primary underline" href={explorerUrl(item.network, item.txid)} target="_blank" rel="noreferrer noopener" title={item.txid}>{item.txid.slice(0, 10)}…</a>}
              </td>
              <td className="p-3">
                <div className="flex flex-wrap gap-2">
                  {status === 'awaiting_approval' && withdrawalStatus === 'pending' && <Button size="sm" onClick={() => approve(item)}>Approve</Button>}
                  {status === 'manual_review' && <Button size="sm" onClick={() => confirmReview(item)}>Confirm review</Button>}
                  {(status === 'approved' || (status === 'failed' && withdrawalStatus === 'failed')) && <Button size="sm" disabled={paused} onClick={() => send(item, status === 'failed' ? 'Retry and send TRX' : 'Send TRX')}>Send TRX</Button>}
                  {status === 'sending' && <Button size="sm" variant="outline" onClick={() => send(item, 'Check broadcast status')}>Check status</Button>}
                  {canReject && <Button size="sm" variant="ghost" onClick={() => reject(item)}>Reject</Button>}
                </div>
              </td>
            </tr>
          })}
        </tbody>
      </table>
    </div>}
    <AdminPasswordDialog
      open={Boolean(pending)}
      onOpenChange={(open) => { if (!open) setPending(null) }}
      title={pending?.title ?? ''}
      description={pending?.description ?? ''}
      confirmLabel={pending?.confirmLabel ?? 'Confirm'}
      onConfirm={async (password) => { if (pending) await pending.run(password) }} />
  </TronCard>
}
