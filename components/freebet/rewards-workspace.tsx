'use client'
import { useState } from 'react'
import useSWR from 'swr'
import Link from 'next/link'
import { ChevronRight } from 'lucide-react'
import { AppShell } from '@/components/freebet/app-shell'
import { QualificationTracker } from '@/components/freebet/qualification-tracker'
import { WithdrawalCenter } from '@/components/freebet/withdrawal-center'
import { formatNaira } from '@/lib/format'
import { formatTrx } from '@/lib/tron/amount'
import type { PublicQualificationRules } from '@/lib/server/public-rules'

const fetcher = (url: string) => fetch(url).then((r) => r.json())

const methodLabels: Record<string, string> = { airtime: 'Airtime', bank: 'Bank transfer', tron: 'TRX (TRON)' }
const tronStatusLabels: Record<string, string> = {
  awaiting_approval: 'Awaiting approval',
  manual_review: 'Under review',
  approved: 'Approved',
  sending: 'Sending',
  sent: 'Sent',
  failed: 'Failed',
  cancelled: 'Rejected',
}

function withdrawalStatus(row: any) {
  const tron = row.tron as { status?: string } | null
  if (tron?.status) return tronStatusLabels[tron.status] ?? String(tron.status).replaceAll('_', ' ')
  if (row.status === 'rejected') return 'Rejected'
  if (row.status === 'pending') return 'Pending'
  return String(row.status ?? '').replaceAll('_', ' ')
}

function tronAmount(row: any) {
  const tron = row.tron as { final_trx_sun?: string | null; estimate_trx_sun?: string | null } | null
  if (!tron) return null
  if (tron.final_trx_sun) return `${formatTrx(tron.final_trx_sun)} TRX`
  if (tron.estimate_trx_sun) return `≈ ${formatTrx(tron.estimate_trx_sun)} TRX`
  return null
}

export function RewardsWorkspace({ qualificationRules }: { qualificationRules: PublicQualificationRules | null }) {
  const [tab, setTab] = useState<'history' | 'withdrawals'>('history')
  const [filter, setFilter] = useState('all')
  const { data } = useSWR('/api/rewards', fetcher)
  const rows = data?.history?.rows ?? []
  const withdrawals = data?.withdrawals?.rows ?? []
  const filtered = filter === 'all' ? rows : rows.filter((row: any) => row.type === filter)

  return <AppShell>
    <div className="flex flex-col gap-6">
      <QualificationTracker compact rules={qualificationRules} />
      <div>
        <p className="text-sm font-medium text-primary">Rewards wallet</p>
        <h1 className="font-display text-3xl font-black">Your reward credits</h1>
        <div className="mt-3 flex flex-wrap items-center gap-4">
          <Link href="/referrals" className="inline-flex text-sm font-bold text-primary">Open referral hub <ChevronRight className="ml-1 size-4" /></Link>
          <Link href="/earn" className="inline-flex text-sm font-bold text-primary">Earn more credits <ChevronRight className="ml-1 size-4" /></Link>
        </div>
      </div>
      <WithdrawalCenter />
      <div className="grid gap-3 sm:grid-cols-3">
        <Card label="Available" value={formatNaira(data?.summary?.available ?? 0)} />
        <Card label="Pending" value={formatNaira(data?.summary?.pending ?? 0)} />
        <Card label="Prediction points" value={String(data?.summary?.prediction_points ?? 0)} />
      </div>
      <section className="rounded-2xl border bg-card">
        <div className="flex flex-wrap justify-between gap-3 border-b p-4">
          <div className="flex gap-1 rounded-xl bg-muted p-1">
            <button onClick={() => setTab('history')} aria-pressed={tab === 'history'} className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === 'history' ? 'bg-background shadow-sm' : ''}`}>History</button>
            <button onClick={() => setTab('withdrawals')} aria-pressed={tab === 'withdrawals'} className={`rounded-lg px-3 py-2 text-sm font-semibold ${tab === 'withdrawals' ? 'bg-background shadow-sm' : ''}`}>Withdrawals</button>
          </div>
          {tab === 'history' && <select value={filter} onChange={(e) => setFilter(e.target.value)} className="rounded-lg border bg-background px-3 text-sm" aria-label="Filter history">
            <option value="all">All</option>
            <option value="prize">Weekly prizes</option>
            <option value="offer">Offers</option>
            <option value="referral_general">General referrals</option>
            <option value="spin">Spin wheel</option>
          </select>}
        </div>
        <div className="overflow-x-auto p-4">
          {tab === 'history' ? <table className="w-full text-left text-sm">
            <thead><tr><th className="pb-2">Date</th><th>Description</th><th>Amount</th><th>Status</th></tr></thead>
            <tbody>{filtered.map((row: any) => <tr className="border-t" key={row.id}>
              <td className="py-3">{new Date(row.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })}</td>
              <td>{row.description}</td>
              <td>{formatNaira(row.amount_naira ?? row.amount)}</td>
              <td>{row.status}</td>
            </tr>)}</tbody>
          </table> : <table className="w-full text-left text-sm">
            <thead><tr><th className="pb-2">Date</th><th>Method</th><th>Amount</th><th>Status</th><th>Transaction</th></tr></thead>
            <tbody>{withdrawals.map((row: any) => {
              const tron = row.tron as { address?: string | null; txid?: string | null; explorer_url?: string | null } | null
              return <tr className="border-t align-top" key={row.id}>
                <td className="py-3">{new Date(row.created_at).toLocaleString('en-NG', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Lagos' })}</td>
                <td className="py-3">
                  {methodLabels[row.method] ?? row.method}
                  {row.reference && <span className="block text-xs text-muted-foreground">{row.reference}</span>}
                </td>
                <td className="py-3">
                  {formatNaira(row.amount_naira ?? row.amount)}
                  {row.method === 'tron' && tronAmount(row) && <span className="block text-xs text-muted-foreground">{tronAmount(row)}</span>}
                </td>
                <td className="py-3">
                  {withdrawalStatus(row)}
                  {row.reason && <span className="block max-w-56 text-xs text-muted-foreground">{row.reason}</span>}
                </td>
                <td className="py-3">
                  {tron?.txid && tron?.explorer_url
                    ? <a className="font-mono text-xs text-primary underline" href={tron.explorer_url} target="_blank" rel="noreferrer noopener" title={tron.txid}>{tron.txid.slice(0, 10)}…</a>
                    : <span className="text-xs text-muted-foreground">—</span>}
                </td>
              </tr>
            })}</tbody>
          </table>}
          {(tab === 'history' ? filtered : withdrawals).length === 0 && <p className="py-6 text-center text-sm text-muted-foreground">No records yet.</p>}
        </div>
      </section>
    </div>
  </AppShell>
}

function Card({ label, value }: { label: string; value: string }) {
  return <div className="rounded-2xl border bg-card p-4">
    <p className="text-sm text-muted-foreground">{label}</p>
    <p className="mt-2 text-2xl font-black">{value}</p>
  </div>
}
