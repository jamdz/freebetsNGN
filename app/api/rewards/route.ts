import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buildPagination, parsePagination } from '@/lib/admin-pagination'
import { parseWalletSummary } from '@/lib/wallet'
import { getTronNetwork, isTronTestnet } from '@/lib/server/tron/config'
import { loadTronSettings } from '@/lib/server/tron/settings'
import { resolveTronRate } from '@/lib/server/tron/rate'

export async function GET(request: Request) {
  const supabase = await createClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

  const admin = createAdminClient()
  const params = new URL(request.url).searchParams
  const { page, pageSize, from, to } = parsePagination(params, { defaultSize: 10, allowed: [10, 25, 50] })
  const type = params.get('type')
  const types = type === 'prizes' ? ['prize']
    : type === 'offers' ? ['offer']
    : type === 'referrals' ? ['referral_general', 'referral_promo']
    : type === 'spin' ? ['spin']
    : type === 'withdrawals' ? ['withdrawal']
    : type === 'adjustments' ? ['adjustment']
    : null

  let ledgerQuery = admin
    .from('wallet_ledger')
    .select('id,created_at,type,amount_naira,status,available_at,note,source_reference', { count: 'exact' })
    .eq('user_id', user.id)
    .order('created_at', { ascending: false })
    .range(from, to)
  if (types) ledgerQuery = ledgerQuery.in('type', types)

  const [summary, qualified, rules, bank, ledger, withdrawals] = await Promise.all([
    admin.rpc('wallet_summary', { p_user_id: user.id }),
    admin.rpc('is_user_qualified', { p_user_id: user.id }),
    admin.from('app_config').select('withdrawal_rules').eq('id', true).maybeSingle(),
    admin.from('bank_accounts').select('bank_name,account_number,account_name,changed_at').eq('user_id', user.id).maybeSingle(),
    ledgerQuery,
    admin.from('withdrawals').select('id,method,amount_naira,fee_naira,status,reference,created_at,reject_reason,processed_at', { count: 'exact' }).eq('user_id', user.id).order('created_at', { ascending: false }).range(from, to),
  ])
  if (ledger.error || withdrawals.error || bank.error || rules.error || summary.error || qualified.error) return NextResponse.json({ error: 'Unable to load rewards' }, { status: 500 })

  const saved = bank.data ? { ...bank.data, account_number: `••••${String(bank.data.account_number).slice(-4)}` } : null
  const ruleData: any = rules.data?.withdrawal_rules ?? {}

  let tron: { enabled: boolean; network: 'nile' | 'mainnet' | null; testnet: boolean; rate: { ngn_per_trx_micro: number; usd_per_trx_micro: number | null; source: string; at: string } | null; error?: string } = { enabled: false, network: null, testnet: false, rate: null }
  if (ruleData.tronEnabled === true) {
    try {
      const network = getTronNetwork()
      const settings = await loadTronSettings(admin)
      if (!settings) {
        tron = { enabled: false, network, testnet: isTronTestnet(), rate: null, error: 'TRX withdrawals are temporarily unavailable.' }
      } else if (settings.paused) {
        tron = { enabled: true, network, testnet: isTronTestnet(), rate: null, error: 'TRX payouts are paused right now. Try again later.' }
      } else {
        const resolved = await resolveTronRate(admin, settings, { allowFetch: true })
        tron = 'error' in resolved
          ? { enabled: true, network, testnet: isTronTestnet(), rate: null, error: resolved.error }
          : {
              enabled: true,
              network,
              testnet: isTronTestnet(),
              rate: {
                ngn_per_trx_micro: Number(resolved.rate.ngnPerTrxMicro),
                usd_per_trx_micro: Number(resolved.rate.usdPerTrxMicro),
                source: resolved.rate.source,
                at: resolved.rate.at,
              },
            }
      }
    } catch {
      tron = { enabled: false, network: null, testnet: false, rate: null, error: 'TRX withdrawals are temporarily unavailable.' }
    }
  }

  const parsedSummary = parseWalletSummary(summary.data)
  const sum = parsedSummary ? { ...(summary.data as Record<string, unknown>), available: parsedSummary.available, available_promo: parsedSummary.availablePromo, pending: parsedSummary.pending } : (summary.data ?? {})
  const byType = parsedSummary?.byType ?? {}
  const sourceCards = { prizes: byType.prize ?? 0, offers: byType.offer ?? 0, referrals: byType.referral_general ?? 0, promo: parsedSummary?.availablePromo ?? 0, spin: byType.spin ?? 0 }
  return NextResponse.json({
    summary: sum,
    qualified: Boolean(qualified.data),
    rules: {
      minAirtimeNaira: ruleData.minAirtimeNaira ?? 0,
      minCashNaira: ruleData.minCashNaira ?? 0,
      cashFeeNaira: ruleData.cashFeeNaira ?? 0,
      bankAccountChangeCooldownDays: ruleData.bankAccountChangeCooldownDays ?? 0,
      paused: ruleData.paused ?? false,
      bankEnabled: ruleData.bankEnabled ?? false,
      tronEnabled: ruleData.tronEnabled ?? false,
      requireEmailVerified: ruleData.requireEmailVerified ?? false,
    },
    tron,
    bank_account: saved,
    history: {
      rows: (ledger.data ?? []).map((row) => ({ ...row, description: row.note, reference: row.source_reference })),
      pagination: buildPagination(page, pageSize, ledger.count ?? 0),
    },
    withdrawals: {
      rows: (withdrawals.data ?? []).map((row) => ({ ...row, amount: row.amount_naira, fee: row.fee_naira, reason: row.reject_reason, expected_at: null })),
      pagination: buildPagination(page, pageSize, withdrawals.count ?? 0),
    },
    source_cards: sourceCards,
  })
}
