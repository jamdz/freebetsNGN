'use client'

import { Button } from '@/components/ui/button'
import { sendAdminJson } from './api'
import { TronCard, TronPill } from './card'
import type { SensitiveAction } from './sensitive-action-dialog'
import type { SettingsResponse } from './types'

type Props = {
  data: SettingsResponse
  ask: (action: SensitiveAction) => void
  onRefresh: () => Promise<void>
  notify: (message: string) => void
  audit: (action: string, target: string) => void
}

export function KillSwitchCard({ data, ask, onRefresh, notify, audit }: Props) {
  const settings = data.settings
  if (!settings) return null
  const paused = settings.paused

  const toggle = () => ask({
    title: paused ? 'Resume TRX payouts' : 'Pause all TRX payouts',
    description: paused
      ? 'Resuming lets users request TRX withdrawals and lets admins send approved payouts again (and cron, if automatic mode is on).'
      : 'This is an immediate kill switch: new TRX withdrawal requests are refused, admin sends are blocked and cron batches stop. In-flight broadcasts still reconcile.',
    confirmLabel: paused ? 'Resume payouts' : 'Pause payouts',
    danger: !paused,
    phrase: paused ? { expected: 'RESUME', label: 'Type RESUME to confirm resuming payouts' } : undefined,
    run: async ({ password, totp }) => {
      await sendAdminJson('/api/admin/tron/settings', 'PUT', {
        admin_password: password,
        totp_code: totp,
        settings: { paused: !paused },
      })
      audit('update_tron_settings', paused ? 'paused:false' : 'paused:true')
      notify(paused ? 'TRX payouts resumed.' : 'TRX payouts paused.')
      await onRefresh()
    },
  })

  return <TronCard
    title="Kill switch"
    subtitle="Stops every TRX payout path in one place."
    action={<TronPill tone={paused ? 'danger' : 'primary'}>{paused ? 'Paused' : 'Active'}</TronPill>}
  >
    <div className={`flex flex-1 flex-col justify-between rounded-lg border p-4 ${paused ? 'border-destructive/40 bg-destructive/10' : 'border-primary/40 bg-primary/10'}`}>
      <div>
        <p className={`font-display text-2xl font-bold ${paused ? 'text-destructive' : 'text-primary'}`}>{paused ? 'Payouts are paused' : 'Payouts are active'}</p>
        <p className="mt-1 text-sm leading-relaxed text-foreground">
          {paused
            ? 'New TRX requests are refused and no admin or cron send can run. This is the safe default.'
            : 'TRX requests and sends are allowed within the configured limits and rate rules.'}
        </p>
      </div>
      <Button className="mt-4 self-start" variant={paused ? 'default' : 'destructive'} onClick={toggle}>{paused ? 'Resume payouts' : 'Pause payouts'}</Button>
    </div>
  </TronCard>
}
