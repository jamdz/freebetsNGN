'use client'

import { Badge } from '@/components/ui/badge'
import { formatTrx } from '@/lib/tron/amount'
import { TronCard } from './card'
import { formatDate } from './api'
import type { Overview } from './types'

export function BatchLogCard({ data }: { data: Overview }) {
  const batches = data.batches ?? []
  return <TronCard
    title="Batch log"
    subtitle="Every automatic run: time, items, sent, failed, total TRX and the remaining wallet balance. The cron refreshes the rate first and leaves leftovers for the next run."
  >
    {batches.length === 0 ? <p className="rounded-lg border border-dashed border-border p-6 text-center text-sm text-muted-foreground">
      No automatic batches yet.
    </p> : <div className="overflow-x-auto rounded-xl border border-border">
      <table className="w-full min-w-[820px] text-left text-sm">
        <thead><tr className="border-b border-border text-xs text-muted-foreground">
          <th className="p-3">Time</th>
          <th className="p-3">Items</th>
          <th className="p-3">Sent</th>
          <th className="p-3">Failed</th>
          <th className="p-3">Total TRX</th>
          <th className="p-3">Remaining balance</th>
          <th className="p-3">Notes</th>
        </tr></thead>
        <tbody>
          {batches.map((batch) => <tr key={batch.id} className="border-b border-border align-top last:border-b-0">
            <td className="p-3 text-xs">
              <span className="block font-semibold text-foreground">{formatDate(batch.started_at)}</span>
              <span className="block text-muted-foreground">{batch.trigger}{batch.actor ? ` · ${batch.actor}` : ''}</span>
            </td>
            <td className="p-3">
              {batch.items}
              {batch.held_for_review > 0 && <span className="block text-xs text-muted-foreground">{batch.held_for_review} held for review</span>}
            </td>
            <td className="p-3">
              {batch.sent}
              {batch.processing > 0 && <span className="block text-xs text-muted-foreground">{batch.processing} awaiting confirmation</span>}
            </td>
            <td className="p-3">{batch.failed}</td>
            <td className="p-3 font-semibold">{formatTrx(batch.total_trx_sun)} TRX</td>
            <td className="p-3">{batch.remaining_balance_sun !== null ? `${formatTrx(batch.remaining_balance_sun)} TRX` : '—'}</td>
            <td className="p-3 text-xs">
              {batch.breaker_tripped
                ? <Badge className="border-destructive/40 bg-destructive/10 text-[10px] uppercase text-destructive">Paused · {(batch.breaker_reason ?? 'breaker').replaceAll('_', ' ')}</Badge>
                : <span className="text-muted-foreground">{batch.note ? batch.note.replaceAll('_', ' ') : '—'}</span>}
            </td>
          </tr>)}
        </tbody>
      </table>
    </div>}
  </TronCard>
}
