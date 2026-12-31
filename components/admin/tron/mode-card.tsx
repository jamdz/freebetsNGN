'use client'

import { Button } from '@/components/ui/button'
import { formatNaira } from '@/lib/format'
import { formatTrx } from '@/lib/tron/amount'
import { sendAdminJson } from './api'
import { TronAlert, TronCard, TronPill } from './card'
import type { SensitiveAction } from './sensitive-action-dialog'
import type { BalanceResponse, SettingsResponse } from './types'

type Props = {
  data: SettingsResponse
  balance?: BalanceResponse | null
  ask: (action: SensitiveAction) => void
  onRefresh: () => Promise<void>
  notify: (message: string) => void
  audit: (action: string, target: string) => void
}

function ModeOption({ active, title, body, onClick }: { active: boolean; title: string; body: string; onClick?: () => void }) {
  return <button
    type="button"
    aria-pressed={active}
    onClick={onClick}
    disabled={!onClick}
    className={`rounded-lg border p-3 text-left transition-colors ${active ? 'border-primary bg-primary/10' : 'border-border bg-background hover:bg-muted/60'} disabled:cursor-default disabled:hover:bg-background`}
  >
    <span className="flex items-center justify-between gap-2">
      <span className="text-sm font-semibold text-foreground">{title}</span>
      <span className={`size-3.5 rounded-full border ${active ? 'border-primary bg-primary' : 'border-border bg-background'}`} aria-hidden="true" />
    </span>
    <span className="mt-1 block text-xs leading-relaxed text-muted-foreground">{body}</span>
  </button>
}

export function ModeCard({ data, balance, ask, onRefresh, notify, audit }: Props) {
  const settings = data.settings
  if (!settings) return null
  const automatic = settings.mode === 'automatic'

  const limitSummary = [
    `Per withdrawal: ${settings.max_per_withdrawal_ngn !== null ? formatNaira(settings.max_per_withdrawal_ngn) : 'no limit'}`,
    `Per user daily: ${settings.per_user_daily_ngn !== null ? formatNaira(settings.per_user_daily_ngn) : 'no limit'}`,
    `Global daily: ${settings.global_daily_ngn !== null ? formatNaira(settings.global_daily_ngn) : 'no limit'}`,
    `Auto-send up to: ${settings.review_threshold_ngn !== null ? formatNaira(settings.review_threshold_ngn) : 'not set (nothing is sent automatically)'}`,
    `Batch size: up to ${settings.batch_max_items} payout${settings.batch_max_items === 1 ? '' : 's'} per run`,
    `Low balance alert: ${formatTrx(settings.low_trx_alert_sun)} TRX`,
  ]
  const balanceLine = balance?.balance_trx
    ? `Wallet balance: ${balance.balance_trx} TRX${balance.value_ngn_micro ? ` (about ${formatNaira(Math.round(Number(balance.value_ngn_micro) / 1_000_000))})` : ''}`
    : 'Wallet balance: unavailable right now'

  const toAutomatic = () => ask({
    title: 'Switch TRX payouts to automatic',
    description: 'In automatic mode each cron run sends requested payouts that pass the auto rules (up to the batch size and the auto-send threshold, never new addresses or flagged accounts) while the kill switch is off. The circuit breaker pauses payouts after 3 consecutive failures, low balance, a stale rate, a request spike or a chain error. You must type AUTOMATE and confirm with your password and authenticator code.',
    confirmLabel: 'Enable automatic mode',
    danger: true,
    details: [balanceLine, ...limitSummary],
    phrase: { expected: 'AUTOMATE', label: 'Type AUTOMATE to confirm' },
    run: async ({ password, totp }) => {
      await sendAdminJson('/api/admin/tron/settings', 'PUT', {
        admin_password: password,
        totp_code: totp,
        confirm_automate: 'AUTOMATE',
        settings: { mode: 'automatic', automation_enabled: true },
      })
      audit('update_tron_settings', 'mode:automatic')
      notify('Automatic TRX payouts enabled. Payouts still respect the kill switch and limits.')
      await onRefresh()
    },
  })

  // Switching to Manual is instant: no password or TOTP, so automation can always be stopped.
  const toManual = async () => {
    try {
      await sendAdminJson('/api/admin/tron/automation', 'POST', {})
      audit('update_tron_settings', 'mode:manual')
      notify('TRX payouts are back in manual mode.')
      await onRefresh()
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : 'Unable to switch to manual mode.')
    }
  }

  const toggleAutomation = () => ask({
    title: settings.automation_enabled ? 'Pause automatic sending' : 'Resume automatic sending',
    description: settings.automation_enabled
      ? 'The cron job will stop sending approved payouts (in-flight broadcasts still reconcile).'
      : 'The cron job will send approved payouts up to the batch size while the kill switch is off.',
    confirmLabel: settings.automation_enabled ? 'Pause automation' : 'Resume automation',
    run: async ({ password, totp }) => {
      await sendAdminJson('/api/admin/tron/settings', 'PUT', {
        admin_password: password,
        totp_code: totp,
        settings: { automation_enabled: !settings.automation_enabled },
      })
      notify(settings.automation_enabled ? 'Automatic sending paused.' : 'Automatic sending resumed.')
      await onRefresh()
    },
  })

  const toggleUserTron = () => ask({
    title: data.tron_enabled ? 'Disable TRX withdrawals for users' : 'Enable TRX withdrawals for users',
    description: data.tron_enabled
      ? 'Users will no longer be able to request TRX payouts. Existing requests keep their status.'
      : 'The TRX (TRON) withdrawal option becomes available to users while the kill switch is off.',
    confirmLabel: data.tron_enabled ? 'Disable TRX' : 'Enable TRX',
    run: async ({ password, totp }) => {
      await sendAdminJson('/api/admin/tron/settings', 'PUT', {
        admin_password: password,
        totp_code: totp,
        settings: {},
        tron_enabled: !data.tron_enabled,
      })
      notify(data.tron_enabled ? 'TRX withdrawals are disabled for users.' : 'TRX withdrawals are enabled for users.')
      await onRefresh()
    },
  })

  return <TronCard
    title="Payout mode"
    subtitle="Manual is the default. Automatic requires a typed confirmation plus password and TOTP."
    action={<TronPill tone={automatic ? 'primary' : 'muted'}>{automatic ? 'Automatic' : 'Manual'}</TronPill>}
  >
    <div className="grid gap-2 sm:grid-cols-2">
      <ModeOption active={!automatic} title="Manual" body="Admins approve and send each payout by hand." onClick={automatic ? () => void toManual() : undefined} />
      <ModeOption active={automatic} title="Automatic" body="Cron sends requested payouts that pass the auto rules while the kill switch is off." onClick={!automatic ? toAutomatic : undefined} />
    </div>

    {automatic && <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-muted/40 p-3">
      <div>
        <p className="text-sm font-semibold text-foreground">Automatic sending is {settings.automation_enabled ? 'on' : 'off'}</p>
        <p className="text-xs text-muted-foreground">Batch size {settings.batch_max_items} · kill switch {settings.paused ? 'on (paused)' : 'off (active)'}</p>
      </div>
      <Button size="sm" variant="outline" onClick={toggleAutomation}>{settings.automation_enabled ? 'Pause automation' : 'Resume automation'}</Button>
    </div>}

    <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-4">
      <div>
        <p className="text-sm font-semibold text-foreground">TRX withdrawals for users</p>
        <p className="text-xs text-muted-foreground">{data.tron_enabled ? 'Users can request TRX payouts.' : 'Hidden from the withdrawal page.'}</p>
      </div>
      <Button size="sm" variant={data.tron_enabled ? 'outline' : 'default'} onClick={toggleUserTron}>{data.tron_enabled ? 'Disable TRX' : 'Enable TRX'}</Button>
    </div>

    {!data.migration_applied && <div className="mt-3"><TronAlert>Apply the wallet vault migration before changing payout controls.</TronAlert></div>}
  </TronCard>
}
