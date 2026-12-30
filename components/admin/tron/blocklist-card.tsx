'use client'

import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { AdminPasswordDialog } from '@/components/admin/admin-password-dialog'
import { sendAdminJson } from './api'
import { TronCard, inputClass } from './card'
import type { Overview } from './types'

type ConfirmRequest = { title: string; description: string; confirmLabel: string; run: (password: string) => Promise<void> }

export function BlocklistCard({ data, onChanged }: { data: Overview; onChanged: (message: string) => Promise<void> }) {
  const [address, setAddress] = useState('')
  const [reason, setReason] = useState('')
  const [pending, setPending] = useState<ConfirmRequest | null>(null)

  const mutateList = (action: 'add' | 'remove', target: string, message: string) => setPending({
    title: action === 'add' ? 'Block this TRON address' : 'Unblock this TRON address',
    description: action === 'add' ? 'Users will not be able to request TRX payouts to this address.' : 'Users will be able to use this address again.',
    confirmLabel: action === 'add' ? 'Block address' : 'Unblock',
    run: async (password) => {
      await sendAdminJson('/api/admin/tron/blocklist', 'POST', { admin_password: password, action, address: target, reason: reason.trim() || undefined })
      if (action === 'add') { setAddress(''); setReason('') }
      await onChanged(message)
    },
  })

  return <TronCard title="Blocked addresses" subtitle="Addresses that can never receive a TRX payout. The payout wallet and the zero address are always rejected too.">
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex min-w-64 flex-1 flex-col text-sm font-medium"><span>TRON address</span>
        <input className={`${inputClass} font-mono`} placeholder="T…" spellCheck={false} value={address} onChange={(event) => setAddress(event.target.value)} />
      </label>
      <label className="flex min-w-40 flex-1 flex-col text-sm font-medium"><span>Reason (optional)</span>
        <input className={inputClass} value={reason} onChange={(event) => setReason(event.target.value)} />
      </label>
      <Button disabled={address.trim().length < 34} onClick={() => mutateList('add', address.trim(), 'Address blocked.')}>Block</Button>
    </div>
    {data.blocked.length > 0 && <ul className="mt-3 divide-y divide-border rounded-lg border border-border text-sm">
      {data.blocked.map((row) => <li key={row.address} className="flex flex-wrap items-center justify-between gap-2 p-2">
        <span className="break-all font-mono text-xs">{row.address}{row.reason ? <span className="ml-2 font-sans text-muted-foreground">· {row.reason}</span> : null}</span>
        <Button size="sm" variant="ghost" onClick={() => mutateList('remove', row.address, 'Address unblocked.')}>Unblock</Button>
      </li>)}
    </ul>}
    <AdminPasswordDialog
      open={Boolean(pending)}
      onOpenChange={(open) => { if (!open) setPending(null) }}
      title={pending?.title ?? ''}
      description={pending?.description ?? ''}
      confirmLabel={pending?.confirmLabel ?? 'Confirm'}
      onConfirm={async (password) => { if (pending) await pending.run(password) }} />
  </TronCard>
}
