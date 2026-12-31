'use client'

import { useMemo, useState } from 'react'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { formatNaira } from '@/lib/format'
import { formatMicro, formatTrx, shortenTronAddress } from '@/lib/tron/amount'
import { MAX_BULK_APPROVE } from '@/lib/tron/constants'
import { isAging } from '@/lib/tron/payout-automation'
import { formatDate, sendAdminJson } from './api'
import { TronCard, TronAlert } from './card'
import { SensitiveActionDialog, type SensitiveAction } from './sensitive-action-dialog'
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

const statusLabels: Record<string, string> = {
  awaiting_approval: 'Awaiting approval',
  manual_review: 'Manual review',
  approved: 'Approved',
  sending: 'Broadcasting',
  sent: 'Sent',
  failed: 'Failed',
  cancelled: 'Rejected',
}

const reviewLabels: Record<string, string> = {
  new_address: 'New wallet address for this user',
  above_review_threshold: 'Above the manual review threshold',
  auto_threshold_unset: 'No automatic review threshold is configured',
  new_account: 'Account is new',
  account_flagged: 'Account is not active',
  caps_exceeded: 'Daily TRX payout caps reached',
  rate_deviation: 'Rate moved beyond the allowed deviation',
  rate_unavailable: 'TRX rate was unavailable at send time',
  amount_out_of_range: 'TRX amount is outside the allowed range',
  address_blocked: 'Wallet address is on the TRX blocklist',
}

const closedStatuses = new Set(['sent', 'cancelled'])

function formatAge(createdAt: string, ageSeconds?: number) {
  const seconds = typeof ageSeconds === 'number'
    ? ageSeconds
    : Math.max(0, Math.floor((Date.now() - Date.parse(createdAt)) / 1000)) || 0
  if (seconds < 60) return 'just now'
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m ago`
  if (seconds < 86400) return `${Math.floor(seconds / 3600)}h ago`
  return `${Math.floor(seconds / 86400)}d ago`
}

function explorerUrl(base: string | undefined, network: string, txid: string) {
  const fallback = network === 'mainnet' ? 'https://tronscan.org/#/transaction/' : 'https://nile.tronscan.org/#/transaction/'
  return `${base?.trim() || fallback}${encodeURIComponent(txid)}`
}

type Props = {
  data: Overview
  paused: boolean
  onChanged: (message: string) => Promise<void>
}

export function PayoutQueue({ data, paused, onChanged }: Props) {
  const [pending, setPending] = useState<SensitiveAction | null>(null)
  const [statusFilter, setStatusFilter] = useState('all')
  const [flagFilter, setFlagFilter] = useState('all')
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<Set<string>>(new Set())

  const blockedAddresses = useMemo(() => new Set(data.blocked.map((row) => row.address)), [data.blocked])

  const items = useMemo(() => {
    const q = query.trim().toLowerCase()
    return data.items.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (flagFilter === 'new_address' && !item.is_new_address) return false
      if (flagFilter === 'new_account' && !item.is_new_account) return false
      if (q) {
        const haystack = [item.user?.nickname, item.user?.email, item.address, item.reference, item.txid].filter(Boolean).join(' ').toLowerCase()
        if (!haystack.includes(q)) return false
      }
      return true
    })
  }, [data.items, statusFilter, flagFilter, query])

  const canApprove = (item: TronItem) =>
    (item.status === 'awaiting_approval' || item.status === 'manual_review') &&
    ['pending', 'on_hold', 'approved'].includes(item.withdrawal_status ?? '')

  const canReject = (item: TronItem) => {
    const withdrawalStatus = item.withdrawal_status ?? ''
    return ['awaiting_approval', 'manual_review', 'approved'].includes(item.status) &&
      !['sent', 'rejected'].includes(withdrawalStatus)
  }

  const sendMax = Math.min(100, Math.max(1, data.settings?.batch_max_items ?? 5))
  const canSend = (item: TronItem) =>
    item.status === 'approved' && item.withdrawal_status === 'approved' && item.payable_here
  const canRetry = (item: TronItem) =>
    item.status === 'failed' && item.payable_here && ['failed', 'approved', 'processing'].includes(item.withdrawal_status ?? '')
  const canCheckStatus = (item: TronItem) =>
    item.status === 'sending' && Boolean(item.txid) && item.payable_here
  const canSelect = (item: TronItem) => canApprove(item) || canSend(item)

  const selectableIds = items.filter(canSelect).map((item) => item.withdrawal_id)
  const selectedIds = [...selected].filter((id) => selectableIds.includes(id))
  const selectedApproveIds = items.filter((item) => canApprove(item) && selected.has(item.withdrawal_id)).map((item) => item.withdrawal_id)
  const selectedSendCount = items.filter((item) => canSend(item) && selected.has(item.withdrawal_id)).length
  const selectedLimit = Math.max(MAX_BULK_APPROVE, sendMax)

  const toggle = (id: string) => {
    setSelected((current) => {
      const next = new Set(current)
      if (next.has(id)) next.delete(id)
      else if (next.size < selectedLimit) next.add(id)
      return next
    })
  }

  const toggleAll = () => {
    setSelected((current) => {
      if (selectedIds.length > 0 && selectedIds.every((id) => current.has(id))) return new Set()
      return new Set(selectableIds.slice(0, selectedLimit))
    })
  }

  const approve = (item: TronItem) => setPending({
    title: 'Approve TRX payout',
    description: `Approve ${formatNaira(item.amount_naira ?? 0)} for ${shortenTronAddress(item.address)}. The payout moves to Approved; nothing is sent on-chain from this action.`,
    confirmLabel: 'Approve',
    run: async ({ password, totp }) => {
      await sendAdminJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', {
        action: 'approve',
        admin_password: password,
        totp_code: totp,
      })
      setSelected((current) => { const next = new Set(current); next.delete(item.withdrawal_id); return next })
      await onChanged(`Withdrawal ${item.reference ?? ''} approved.`)
    },
  })

  const reject = (item: TronItem) => setPending({
    title: 'Reject TRX withdrawal',
    description: `The ${formatNaira(item.amount_naira ?? 0)} is returned to the user's balance through the withdrawal refund. This cannot be undone.`,
    confirmLabel: 'Reject',
    danger: true,
    reason: { label: 'Rejection reason', placeholder: 'Tell the user why this payout was declined', required: true, minLength: 3 },
    run: async ({ password, totp, reason }) => {
      await sendAdminJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', {
        action: 'reject',
        reason,
        admin_password: password,
        totp_code: totp,
      })
      setSelected((current) => { const next = new Set(current); next.delete(item.withdrawal_id); return next })
      await onChanged('Withdrawal rejected and refunded.')
    },
  })

  const block = (item: TronItem) => setPending({
    title: 'Block wallet address',
    description: `${shortenTronAddress(item.address)} will be rejected for every future TRX withdrawal request. Existing payouts are not changed.`,
    confirmLabel: 'Block address',
    danger: true,
    reason: { label: 'Reason (optional)', placeholder: 'e.g. reported fraud or wrong network' },
    run: async ({ password, totp, reason }) => {
      await sendAdminJson(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', {
        action: 'block_address',
        reason,
        admin_password: password,
        totp_code: totp,
      })
      await onChanged('Wallet address blocked.')
    },
  })

  const bulkApprove = () => setPending({
    title: `Approve ${selectedApproveIds.length} TRX payout${selectedApproveIds.length === 1 ? '' : 's'}`,
    description: `Approve ${selectedApproveIds.length} selected payout${selectedApproveIds.length === 1 ? '' : 's'} in one go (maximum ${MAX_BULK_APPROVE}). Each payout is checked individually; any that are no longer awaiting approval are skipped.`,
    confirmLabel: 'Approve selected',
    run: async ({ password, totp }) => {
      const result = await sendAdminJson<{ approved: unknown[]; failed: Array<{ withdrawalId: string; error: string }> }>('/api/admin/tron/payouts/bulk', 'POST', {
        withdrawal_ids: selectedApproveIds,
        admin_password: password,
        totp_code: totp,
      })
      setSelected(new Set())
      await onChanged(result.failed.length
        ? `Approved ${result.approved.length}; ${result.failed.length} skipped.`
        : `Approved ${result.approved.length} payout${result.approved.length === 1 ? '' : 's'}.`)
    },
  })

  const sendItems = (targets: TronItem[], title: string) => setPending({
    title,
    description: `Send ${targets.length} TRX payout${targets.length === 1 ? '' : 's'} on-chain now. Each payout is re-checked right before signing (kill switch, rate and deviation, wallet balance, caps and blocklist). A confirmed transfer cannot be undone.`,
    confirmLabel: targets.length === 1 ? 'Send TRX' : `Send ${targets.length}`,
    danger: true,
    run: async ({ password, totp }) => {
      const result = await sendAdminJson<{ summary: { sent: number; processing: number; failed: number } }>('/api/admin/tron/payouts/send', 'POST', {
        itemIds: targets.map((item) => item.id),
        admin_password: password,
        totp_code: totp,
      })
      setSelected(new Set())
      const { sent, processing, failed } = result.summary
      await onChanged(`TRX send: ${sent} sent, ${processing} awaiting confirmation, ${failed} not sent.`)
    },
  })

  const checkStatus = (item: TronItem) => setPending({
    title: 'Check payout status',
    description: `Look up transaction ${item.txid ? `${item.txid.slice(0, 10)}…` : ''} on the TRON network. If it is confirmed, the payout and withdrawal are marked Sent and the user is notified. This only re-reads the existing transaction and never creates a new one.`,
    confirmLabel: 'Check status',
    run: async ({ password, totp }) => {
      const result = await sendAdminJson<{ status?: string | null; message?: string | null }>(`/api/admin/tron/payouts/${item.withdrawal_id}`, 'POST', {
        action: 'check_status',
        admin_password: password,
        totp_code: totp,
      })
      await onChanged(result.message ?? (result.status === 'sent' ? 'Payout confirmed and marked sent.' : 'Payout is still waiting for confirmation.'))
    },
  })

  const bulkSend = () => {
    const targets = items.filter((item) => canSend(item) && selected.has(item.withdrawal_id))
    if (targets.length === 0) return
    sendItems(targets, `Send ${targets.length} approved TRX payout${targets.length === 1 ? '' : 's'}`)
  }

  return <TronCard title="TRX payout queue" subtitle="Approve, reject or send approved payouts. Sending requires a fresh password and authenticator code; each payout is re-checked right before signing.">
    {paused && <div className="mb-3"><TronAlert tone="warning">TRX payouts are paused (kill switch on). New requests are blocked and the TRX tab is hidden for users.</TronAlert></div>}

    <div className="mb-3 flex flex-wrap items-center gap-2">
      <input
        className="h-9 w-full min-w-48 flex-1 rounded-lg border border-border bg-background px-3 text-sm sm:w-auto"
        placeholder="Search user, address, reference"
        aria-label="Search payouts"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <select
        className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
        aria-label="Filter by status"
        value={statusFilter}
        onChange={(event) => setStatusFilter(event.target.value)}
      >
        <option value="all">All statuses</option>
        {Object.entries(statusLabels).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
      </select>
      <select
        className="h-9 rounded-lg border border-border bg-background px-3 text-sm"
        aria-label="Filter by flag"
        value={flagFilter}
        onChange={(event) => setFlagFilter(event.target.value)}
      >
        <option value="all">All flags</option>
        <option value="new_address">New address</option>
        <option value="new_account">New account</option>
      </select>
      <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
        <Button
          size="sm"
          disabled={selectedApproveIds.length === 0}
          onClick={bulkApprove}
        >
          Bulk approve{selectedApproveIds.length > 0 ? ` (${selectedApproveIds.length}/${MAX_BULK_APPROVE})` : ''}
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={selectedSendCount === 0 || paused || selectedSendCount > sendMax}
          title={paused ? 'TRX payouts are paused (kill switch on).' : selectedSendCount > sendMax ? `Select at most ${sendMax} approved payouts to send in one batch.` : undefined}
          onClick={bulkSend}
        >
          Send approved{selectedSendCount > 0 ? ` (${selectedSendCount}/${sendMax})` : ''}
        </Button>
      </div>
    </div>

    {items.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
      {data.items.length === 0 ? 'No TRX payouts yet.' : 'No payouts match these filters.'}
    </p> : <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[1080px] text-left text-sm">
        <thead><tr className="border-b border-border text-xs text-muted-foreground">
          <th className="w-10 p-3">
            <input
              type="checkbox"
              aria-label="Select all approvable or approved payouts"
              checked={selectedIds.length > 0 && selectedIds.every((id) => selected.has(id))}
              disabled={selectableIds.length === 0}
              onChange={toggleAll}
            />
          </th>
          <th className="p-3">Requested</th>
          <th className="p-3">User</th>
          <th className="p-3">Address</th>
          <th className="p-3">NGN</th>
          <th className="p-3">Est. TRX</th>
          <th className="p-3">Rate</th>
          <th className="p-3">Status</th>
          <th className="p-3">Actions</th>
        </tr></thead>
        <tbody>
          {items.map((item) => {
            const status = item.status
            const withdrawalStatus = item.withdrawal_status ?? ''
            const estimate = item.estimate_trx_sun ? formatTrx(item.estimate_trx_sun) : null
            const finalTrx = item.final_trx_sun ? formatTrx(item.final_trx_sun) : null
            const rateMicro = item.final_ngn_per_trx_micro ?? item.quote_ngn_per_trx_micro
            const alreadyBlocked = blockedAddresses.has(item.address)
            const selectable = canSelect(item)
            const aging = !closedStatuses.has(status) && isAging(item.created_at)
            return <tr key={item.id} className="border-b border-border align-top last:border-b-0">
              <td className="p-3">
                <input
                  type="checkbox"
                  aria-label={`Select payout ${item.reference ?? item.withdrawal_id}`}
                  checked={selected.has(item.withdrawal_id) && selectable}
                  disabled={!selectable || (!selected.has(item.withdrawal_id) && selected.size >= selectedLimit)}
                  onChange={() => toggle(item.withdrawal_id)}
                />
              </td>
              <td className="p-3 text-xs text-muted-foreground">
                <span className="block font-semibold text-foreground">{formatAge(item.created_at, item.age_seconds)}</span>
                <span className="block whitespace-nowrap">{formatDate(item.created_at)}</span>
                <span className="block">{item.reference ?? '—'}</span>
                {aging && <Badge
                  className="mt-1 border-destructive/40 bg-destructive/10 text-[10px] uppercase text-destructive"
                  title="Open for more than 20 hours"
                >Aging</Badge>}
              </td>
              <td className="p-3">
                <span className="block">{item.user?.nickname ?? item.user?.email ?? '—'}</span>
                {item.user?.email && item.user?.nickname && <span className="block text-xs text-muted-foreground">{item.user.email}</span>}
                {item.is_new_account && <Badge className="mt-1 border-amber-500/40 bg-amber-500/10 text-[10px] text-amber-700 dark:text-amber-300">NEW ACCOUNT</Badge>}
              </td>
              <td className="p-3">
                <span className="font-mono text-xs" title={item.address}>{shortenTronAddress(item.address)}</span>
                {item.is_new_address && <Badge className="ml-1 border-primary/40 bg-primary/10 text-[10px] text-foreground">NEW ADDRESS</Badge>}
                {alreadyBlocked && <Badge className="ml-1 border-destructive/40 bg-destructive/10 text-[10px] text-destructive">BLOCKED</Badge>}
                {!item.payable_here && <span className="block text-[11px] text-destructive">Not payable on this deployment ({item.network})</span>}
              </td>
              <td className="p-3">
                {formatNaira(item.amount_naira ?? 0)}
                {item.fee_naira ? <span className="block text-xs text-muted-foreground">fee {formatNaira(item.fee_naira)}</span> : null}
              </td>
              <td className="p-3">
                {estimate ? <span className="font-semibold">{estimate} TRX</span> : <span className="text-muted-foreground">—</span>}
                {finalTrx && finalTrx !== estimate && <span className="block text-xs text-muted-foreground">Final: {finalTrx} TRX</span>}
              </td>
              <td className="p-3 text-xs">
                {rateMicro != null ? <span className="font-semibold">{'\u20a6'}{formatMicro(rateMicro)}</span> : <span className="text-muted-foreground">—</span>}
                <span className="block text-muted-foreground">per TRX</span>
              </td>
              <td className="p-3">
                <Badge className={`border ${statusTone[status] ?? ''}`}>{statusLabels[status] ?? status.replaceAll('_', ' ')}</Badge>
                {item.review_reason && <p className="mt-1 max-w-52 text-xs text-foreground">{reviewLabels[item.review_reason] ?? item.review_reason}</p>}
                {item.reject_reason && <p className="mt-1 max-w-52 text-xs text-muted-foreground">{item.reject_reason}</p>}
                {item.last_error && <p className="mt-1 max-w-52 text-xs text-destructive" title={item.last_error}>{item.last_error}</p>}
                {item.txid && <a
                  className="mt-1 block font-mono text-[11px] text-primary underline"
                  href={explorerUrl(data.explorerBase, item.network, item.txid)}
                  target="_blank"
                  rel="noreferrer noopener"
                  title={item.txid}
                >{item.txid.slice(0, 10)}…</a>}
              </td>
              <td className="p-3">
                <div className="flex flex-wrap gap-2">
                  {canApprove(item) && <Button size="sm" onClick={() => approve(item)}>Approve</Button>}
                  {canCheckStatus(item) && <Button size="sm" variant="outline" onClick={() => checkStatus(item)}>Check status</Button>}
                  {canSend(item) && <Button size="sm" disabled={paused} title={paused ? 'TRX payouts are paused (kill switch on).' : undefined} onClick={() => sendItems([item], 'Send TRX payout')}>Send</Button>}
                  {canRetry(item) && <Button size="sm" variant="outline" disabled={paused} title={paused ? 'TRX payouts are paused (kill switch on).' : undefined} onClick={() => sendItems([item], 'Retry TRX payout')}>Retry</Button>}
                  {canReject(item) && <Button size="sm" variant="outline" onClick={() => reject(item)}>Reject</Button>}
                  {item.address && !alreadyBlocked && <Button size="sm" variant="ghost" onClick={() => block(item)}>Block address</Button>}
                </div>
                {status === 'approved' && withdrawalStatus === 'approved' && <p className="text-xs text-muted-foreground">{paused ? 'Paused — resume payouts before sending.' : `${item.attempt_count > 0 ? `${item.attempt_count} failed attempt${item.attempt_count === 1 ? '' : 's'} so far. ` : ''}Approved — not sent yet.`}</p>}
                {status === 'sending' && <p className="text-xs text-muted-foreground">Waiting for confirmation on chain ({item.attempt_count} attempt{item.attempt_count === 1 ? '' : 's'}). Use Check status once it is confirmed on Tronscan.</p>}
                {status === 'failed' && <p className="text-xs text-muted-foreground">Failed after {item.attempt_count} attempt{item.attempt_count === 1 ? '' : 's'}. Retry checks the chain for the previous transaction first.</p>}
                {status === 'sent' && <p className="text-xs text-muted-foreground">Paid{withdrawalStatus === 'sent' ? '' : ' (withdrawal not marked sent)'}</p>}
              </td>
            </tr>
          })}
        </tbody>
      </table>
    </div>}

    <SensitiveActionDialog
      action={pending}
      onClose={() => setPending(null)} />
  </TronCard>
}
