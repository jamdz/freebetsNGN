'use client'
import useSWR from 'swr'
import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { PaginationControls } from '@/components/admin/pagination-controls'
import { formatNaira } from '@/lib/format'

const fetcher = (url: string) => fetch(url).then((r) => r.json())
const methodLabels: Record<string, string> = { airtime: 'Airtime', bank: 'Bank transfer', tron: 'TRX (TRON)' }

export function WithdrawalsPanel({ audit }: { audit: (action: string, target: string) => void }) {
  const [method, setMethod] = useState('airtime')
  const [status, setStatus] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(10)
  const [query, setQuery] = useState('')
  const swr = useSWR(`/api/admin/withdrawals?page=${page}&page_size=${pageSize}&method=${method}&status=${status}&q=${encodeURIComponent(query)}`, fetcher)

  const act = async (id: string, action: string) => {
    const reason = action === 'reject' ? window.prompt('Rejection reason') : undefined
    const reference = action === 'mark_sent' ? window.prompt('Provider reference') : undefined
    const admin_password = window.prompt('Admin password required to confirm this payout action')
    if (!admin_password) return
    const r = await fetch(`/api/admin/withdrawals/${id}/action`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action, reason, reference, admin_password }) })
    if (r.ok) { audit(`withdrawal_${action}`, id); void swr.mutate() } else { const body = await r.json(); window.alert(body.error); void swr.mutate() }
  }

  const sendTron = async (id: string) => {
    const admin_password = window.prompt('Admin password required to send TRX')
    if (!admin_password) return
    const r = await fetch(`/api/admin/tron/payouts/${id}`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'send', admin_password }) })
    const body = await r.json().catch(() => ({}))
    if (r.ok) { audit('tron_payout_send', id); window.alert(body.result?.status === 'sent' ? `TRX sent. TxID ${body.result.txid ?? ''}` : (body.result?.message ?? 'Broadcast submitted.')) } else { window.alert(body.error ?? 'Unable to send TRX') }
    void swr.mutate()
  }

  const rows = swr.data?.withdrawals ?? []
  const summaryCards: Array<[string, number | undefined, number | undefined]> = [
    ['Pending airtime', swr.data?.summary?.pending_airtime_count, swr.data?.summary?.pending_airtime_sum],
    ['Pending bank', swr.data?.summary?.pending_bank_count, swr.data?.summary?.pending_bank_sum],
    ['Pending TRX', swr.data?.summary?.pending_tron_count, swr.data?.summary?.pending_tron_sum],
    ['Sent today', swr.data?.summary?.sent_today_count ?? 0, swr.data?.summary?.sent_today_sum ?? 0],
    ['Failed today', swr.data?.summary?.failed_today_count ?? 0, swr.data?.summary?.failed_today_sum ?? 0],
  ]

  return <div className="space-y-5">
    <div>
      <p className="text-xs font-bold uppercase tracking-[.18em] text-primary">Admin console</p>
      <h1 className="text-2xl font-bold">Withdrawals</h1>
    </div>
    <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
      {summaryCards.map(([label, count, total]) => <div className="rounded-xl border p-4" key={label}>
        <p className="text-xs text-muted-foreground">{label}</p>
        <p className="mt-2 text-xl font-bold">{count}</p>
        {typeof total === 'number' && <p className="text-xs text-muted-foreground">{formatNaira(total)}</p>}
      </div>)}
    </div>
    <div className="flex flex-wrap gap-2">
      <Button variant={method === 'airtime' ? 'default' : 'outline'} onClick={() => { setMethod('airtime'); setPage(1) }}>Airtime</Button>
      <Button variant={method === 'bank' ? 'default' : 'outline'} onClick={() => { setMethod('bank'); setPage(1) }}>Bank transfers</Button>
      <Button variant={method === 'tron' ? 'default' : 'outline'} onClick={() => { setMethod('tron'); setPage(1) }}>TRX (TRON)</Button>
      <input className="h-9 rounded border bg-background px-3 text-sm" placeholder="Search reference" value={query} onChange={(e) => { setQuery(e.target.value); setPage(1) }} />
      <select className="h-9 rounded border bg-background px-3 text-sm" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1) }}>
        <option value="">All statuses</option>
        {['pending', 'approved', 'processing', 'sent', 'failed', 'rejected', 'on_hold'].map((x) => <option key={x}>{x}</option>)}
      </select>
    </div>
    <p className="text-sm text-muted-foreground">Payout mode: {swr.data?.payout_modes?.[method] ?? 'Loading'} · Send now via API: <span className="font-semibold">Coming with the API configuration update</span></p>
    {swr.error ? <div>Unable to load withdrawals. <Button onClick={() => swr.mutate()}>Retry</Button></div> : !swr.data ? <div className="h-40 animate-pulse rounded bg-muted" /> : rows.length === 0 ? <p className="rounded border p-8 text-center text-sm text-muted-foreground">No withdrawals found.</p> : <div className="overflow-x-auto rounded-xl border">
      <table className="w-full min-w-[850px] text-left text-sm">
        <thead><tr className="border-b"><th className="p-3">User</th><th className="p-3">Method</th><th className="p-3">Amount</th><th className="p-3">Status</th><th className="p-3">Reference</th><th className="p-3">Actions</th></tr></thead>
        <tbody>
          {rows.map((row: any) => {
            const tronItem = row.tron_item as { status: string; review_reason: string | null } | null
            const isTron = row.method === 'tron'
            const terminal = ['sent', 'rejected'].includes(row.status)
            return <tr className="border-b align-top" key={row.id}>
              <td className="p-3">{row.user?.nickname ?? row.user?.email}</td>
              <td className="p-3">{methodLabels[row.method] ?? row.method}</td>
              <td className="p-3">{formatNaira(row.amount)}</td>
              <td className="p-3">
                <Badge variant="outline">{row.status}</Badge>
                {isTron && tronItem && <p className="mt-1 text-xs text-muted-foreground">TRX: {tronItem.status.replaceAll('_', ' ')}{tronItem.review_reason ? ` (${tronItem.review_reason.replaceAll('_', ' ')})` : ''}</p>}
              </td>
              <td className="p-3">{row.reference ?? '—'}</td>
              <td className="p-3">
                <div className="flex flex-wrap gap-2">
                  {!isTron && row.status === 'pending' && <Button size="sm" onClick={() => void act(row.id, 'approve')}>Approve</Button>}
                  {!isTron && ['approved', 'processing'].includes(row.status) && <Button size="sm" variant="outline" disabled>Send now via API</Button>}
                  {isTron && row.status === 'pending' && (!tronItem || tronItem.status === 'awaiting_approval') && <Button size="sm" onClick={() => void act(row.id, 'approve')}>Approve</Button>}
                  {isTron && tronItem?.status === 'manual_review' && <span className="text-xs text-amber-700 dark:text-amber-300">Confirm review in TRX payouts</span>}
                  {isTron && row.status === 'approved' && (!tronItem || tronItem.status === 'approved') && <Button size="sm" onClick={() => void sendTron(row.id)}>Send TRX</Button>}
                  {isTron && row.status === 'failed' && tronItem?.status === 'failed' && <Button size="sm" onClick={() => void sendTron(row.id)}>Retry &amp; send TRX</Button>}
                  {isTron && tronItem?.status === 'sending' && <span className="text-xs text-muted-foreground">Awaiting confirmation</span>}
                  {!terminal && !['failed'].includes(row.status) && <Button size="sm" variant="ghost" onClick={() => void act(row.id, 'reject')}>Reject</Button>}
                </div>
              </td>
            </tr>
          })}
        </tbody>
      </table>
      <PaginationControls page={swr.data.pagination.page} pageSize={swr.data.pagination.page_size} total={swr.data.pagination.total} onPageChange={setPage} onPageSizeChange={(size) => { setPageSize(size); setPage(1) }} />
    </div>}
  </div>
}
