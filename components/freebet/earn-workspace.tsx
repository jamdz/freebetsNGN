'use client'

import { useState, type KeyboardEvent } from 'react'
import useSWR, { type SWRResponse } from 'swr'
import { Check, Copy, Gift, Share2, Sparkles, Users } from 'lucide-react'
import { AppShell } from '@/components/freebet/app-shell'
import { Button } from '@/components/ui/button'
import { OfferwallFrame } from '@/lib/rewards/provider'
import { SmartlinkCard } from '@/components/ads/AdSlot'
import { formatNaira } from '@/lib/format'
import { useAuth } from '@/components/auth-provider'
import { useSiteBrand } from '@/components/site-brand'
import { addLagosDays, lagosDate } from '@/lib/dates'

const TABS = [
  { id: 'offers', label: 'Offers' },
  { id: 'invite', label: 'Invite friends' },
  { id: 'streaks', label: 'Streaks and boosters' },
] as const
type TabId = (typeof TABS)[number]['id']

type ReferralBalances = { in_progress?: number; credited?: number; paid?: number; pending?: number; available?: number }
type ReferralData = {
  program?: { general_enabled?: boolean; general_locked?: boolean }
  general?: { code?: string; link?: string; balances?: ReferralBalances }
  promo?: { balances?: ReferralBalances }
  rules?: { rewardNaira?: number; activeDaysRequired?: number; windowDays?: number; minPredictions?: number }
  pagination?: { total?: number }
}

async function fetchReferralDetails(url: string): Promise<ReferralData> {
  const response = await fetch(url)
  const body = await response.json().catch(() => null)
  if (!response.ok) throw new Error(body?.error ?? 'Unable to load referral details')
  return body
}

function amount(value: unknown) {
  const parsed = Number(value ?? 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export function EarnWorkspace() {
  const { siteName } = useSiteBrand()
  const { user } = useAuth()
  const [tab, setTab] = useState<TabId>('offers')
  const referral = useSWR('/api/referrals/me', fetchReferralDetails)

  const moveTab = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
    event.preventDefault()
    const next = TABS[(index + (event.key === 'ArrowRight' ? 1 : TABS.length - 1)) % TABS.length]
    setTab(next.id)
    document.getElementById(`earn-tab-${next.id}`)?.focus()
  }

  return (
    <AppShell>
      <div className="flex flex-col gap-6">
        <div>
          <p className="text-sm font-medium text-primary">Earn more credits</p>
          <h1 className="font-display text-3xl font-black tracking-tight">Rewards, your way</h1>
          <p className="mt-1 text-sm text-muted-foreground">There is no fixed income. Offer availability varies, and rewards are credited only when requirements are verified.</p>
        </div>

        <SmartlinkCard placement="earn" />

        <div role="tablist" aria-label="Ways to earn" className="flex gap-1 overflow-x-auto rounded-xl bg-muted p-1">
          {TABS.map((item, index) => (
            <button
              key={item.id}
              id={`earn-tab-${item.id}`}
              type="button"
              role="tab"
              aria-selected={tab === item.id}
              aria-controls={`earn-panel-${item.id}`}
              onClick={() => setTab(item.id)}
              onKeyDown={(event) => moveTab(event, index)}
              className={`shrink-0 rounded-lg px-4 py-2 text-sm font-semibold transition-colors ${tab === item.id ? 'bg-background text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}
            >
              {item.label}
            </button>
          ))}
        </div>

        <div role="tabpanel" id={`earn-panel-${tab}`} aria-labelledby={`earn-tab-${tab}`}>
          {tab === 'offers' && (
            <div className="flex flex-col gap-4">
              {user?.id ? <OfferwallFrame userId={user.id} /> : <div className="h-56 animate-pulse rounded-2xl border border-border bg-muted" aria-hidden="true" />}
            </div>
          )}
          {tab === 'invite' && <InviteFriendsTab siteName={siteName} referral={referral} />}
          {tab === 'streaks' && <StreaksTab />}
        </div>
      </div>
    </AppShell>
  )
}

function InviteFriendsTab({ siteName, referral }: { siteName: string; referral: SWRResponse<ReferralData, Error> }) {
  const { data, error, isLoading, mutate } = referral
  const [copied, setCopied] = useState<'code' | 'link' | null>(null)

  const code = data?.general?.code ?? ''
  const link = data?.general?.link ?? ''
  const rules = data?.rules
  const paused = Boolean(data?.program?.general_locked)
  const unavailable = Boolean(error) && !data
  const loading = isLoading && !data
  const referralCount = data?.pagination?.total ?? 0
  const general = data?.general?.balances ?? {}
  const promo = data?.promo?.balances ?? {}
  const totalEarned = amount(general.credited) + amount(general.paid) + amount(promo.available)
  const inProgress = amount(general.in_progress) + amount(promo.pending)

  const copy = async (value: string, target: 'code' | 'link') => {
    if (!value || !navigator.clipboard) return
    try {
      await navigator.clipboard.writeText(value)
      setCopied(target)
      window.setTimeout(() => setCopied((current) => (current === target ? null : current)), 1500)
    } catch {
      // Clipboard access can be denied by browser permissions.
    }
  }

  const shareOnWhatsApp = () => {
    if (!link) return
    window.open(`https://wa.me/?text=${encodeURIComponent(`Join me on ${siteName}: ${link}`)}`, '_blank', 'noopener,noreferrer')
  }

  return (
    <section className="grid gap-4 lg:grid-cols-[1.2fr_.8fr]">
      <div className="rounded-2xl border border-border bg-card p-5">
        <div className="flex items-center gap-3">
          <span className="flex size-11 items-center justify-center rounded-2xl bg-primary/15 text-primary"><Users /></span>
          <div>
            <h2 className="font-display text-xl font-bold">Invite friends</h2>
            <p className="text-sm text-muted-foreground">Share {siteName} with your circle.</p>
          </div>
        </div>

        {error && (
          <div className="mt-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-muted p-3 text-sm" role="status">
            <span>Unable to load your referral details right now.</span>
            <Button size="sm" variant="outline" onClick={() => void mutate()}>Retry</Button>
          </div>
        )}

        <div className="mt-6 rounded-xl border border-border bg-background p-3">
          <p className="text-xs text-muted-foreground">Your referral code</p>
          <div className="mt-1 flex items-center justify-between gap-3">
            <strong className="font-display text-lg">{loading ? '…' : code || '—'}</strong>
            <Button size="sm" variant="outline" disabled={!code} onClick={() => void copy(code, 'code')} aria-label="Copy referral code">
              {copied === 'code' ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
              {copied === 'code' ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap gap-2">
          <Button disabled={!link} onClick={shareOnWhatsApp}>
            <Share2 data-icon="inline-start" />Share on WhatsApp
          </Button>
          <Button variant="outline" disabled={!link} onClick={() => void copy(link, 'link')} aria-label="Copy referral link">
            {copied === 'link' ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}
            {copied === 'link' ? 'Link copied' : 'Copy link'}
          </Button>
        </div>

        {paused && <p className="mt-4 rounded-xl bg-muted p-3 text-sm text-muted-foreground">New general referrals are paused right now. Your existing referrals still count.</p>}
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <p className="text-sm text-muted-foreground">Your referrals</p>
        {loading ? <span className="mt-2 block h-9 w-16 animate-pulse rounded-lg bg-muted" aria-hidden="true" />
          : <p className="mt-2 font-display text-3xl font-black">{unavailable ? '—' : referralCount}</p>}

        <div className="mt-4 grid grid-cols-2 gap-3">
          <div>
            <p className="text-sm text-muted-foreground">Total earned</p>
            {loading ? <span className="mt-1 block h-7 w-20 animate-pulse rounded bg-muted" aria-hidden="true" />
              : <p className="mt-1 font-display text-xl font-bold text-emerald-400">{unavailable ? '—' : formatNaira(totalEarned)}</p>}
          </div>
          <div>
            <p className="text-sm text-muted-foreground">In progress</p>
            {loading ? <span className="mt-1 block h-7 w-20 animate-pulse rounded bg-muted" aria-hidden="true" />
              : <p className="mt-1 font-display text-xl font-bold">{unavailable ? '—' : formatNaira(inProgress)}</p>}
          </div>
        </div>
        <p className="mt-2 text-xs text-muted-foreground">Total earned is referral reward credited to your wallet.</p>

        {rules && (
          <div className="mt-5 rounded-xl bg-primary/10 p-3 text-sm">
            You earn {formatNaira(amount(rules.rewardNaira))} when a friend is active on {amount(rules.activeDaysRequired)} days and makes at least {amount(rules.minPredictions)} predictions within {amount(rules.windowDays)} days.
          </div>
        )}
      </div>
    </section>
  )
}

function StreaksTab() {
  const { user } = useAuth()
  const streakCount = amount(user?.streakCount)
  const boostersBonus = amount(user?.boostersBonus)
  const hasWeeklyBoosters = typeof user?.boostersPerWeek === 'number'
  const boostersPerWeek = amount(user?.boostersPerWeek)
  const cycleLength = typeof user?.streakDays === 'number' && user.streakDays > 0 ? Math.floor(user.streakDays) : 0
  const bonusPerStreak = amount(user?.bonusPerStreak)
  const hasBonus = cycleLength > 0 && bonusPerStreak > 0
  const today = lagosDate(new Date())
  const yesterday = addLagosDays(today, -1)
  const streakIsLive = Boolean(user?.lastVisitDate) && (user?.lastVisitDate === today || user?.lastVisitDate === yesterday)
  const activeStreak = streakIsLive ? streakCount : 0
  const progress = cycleLength > 0 ? activeStreak % cycleLength : 0
  const daysToNext = cycleLength - progress

  const streakCopy = cycleLength > 0
    ? `Visit daily to keep your streak going. ${hasBonus ? `Every ${cycleLength} consecutive days adds ${bonusPerStreak} bonus booster${bonusPerStreak === 1 ? '' : 's'}.` : `Streaks are counted in ${cycleLength}-day cycles.`} Streaks never convert points into cash.`
    : 'Visit daily to keep your streak going. Streaks never convert points into cash.'

  const cycleNote = hasBonus
    ? activeStreak === 0
      ? 'Visit today to start your next cycle.'
      : progress === 0
        ? `Cycle complete. Next bonus booster unlocks after ${cycleLength} more days.`
        : `Next bonus booster in ${daysToNext} ${daysToNext === 1 ? 'day' : 'days'}.`
    : `${progress} of ${cycleLength} days in the current cycle.`

  return (
    <section className="grid gap-4 lg:grid-cols-[1.1fr_.9fr]">
      <div className="rounded-2xl border border-border bg-card p-5">
        <div className="flex items-center gap-2">
          <Sparkles className="text-amber-300" />
          <h2 className="font-display text-xl font-bold">Visit streak</h2>
        </div>
        <p className="mt-1 text-sm text-muted-foreground">{streakCopy}</p>

        <div className="mt-6">
          <p className="text-sm text-muted-foreground">Current streak</p>
          <p className="mt-1 font-display text-3xl font-black">{activeStreak} {activeStreak === 1 ? 'day' : 'days'}</p>
        </div>

        {cycleLength > 0 && (
          <div className="mt-4">
            <div className="flex flex-wrap gap-2" aria-hidden="true">
              {Array.from({ length: cycleLength }, (_, index) => {
                const filled = index < progress
                return (
                  <span key={index} className={`flex size-9 items-center justify-center rounded-full text-sm font-bold ${filled ? 'bg-primary text-primary-foreground' : 'border border-border text-muted-foreground'}`}>
                    {filled ? <Check className="size-4" /> : index + 1}
                  </span>
                )
              })}
            </div>
            <p className="mt-3 text-xs text-muted-foreground">{cycleNote}</p>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-border bg-card p-5">
        <Gift className="text-primary" />
        <h2 className="mt-3 font-display text-xl font-bold">Boosters</h2>
        <div className={`mt-4 grid gap-3 ${hasWeeklyBoosters ? 'grid-cols-2' : ''}`}>
          {hasWeeklyBoosters && (
            <div className="rounded-xl border border-border bg-background p-3">
              <p className="text-xs text-muted-foreground">Boosters per week</p>
              <p className="mt-1 font-display text-2xl font-black">{boostersPerWeek}</p>
            </div>
          )}
          <div className="rounded-xl border border-border bg-background p-3">
            <p className="text-xs text-muted-foreground">Bonus boosters</p>
            <p className="mt-1 font-display text-2xl font-black">{boostersBonus}</p>
          </div>
        </div>
        <p className="mt-3 text-sm leading-6 text-muted-foreground">Boosters multiply prediction points only; they never create reward credits.</p>
      </div>
    </section>
  )
}
