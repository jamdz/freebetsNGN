import { NextResponse } from 'next/server'
import { createClient } from '@/lib/supabase/server'
import { createAdminClient } from '@/lib/supabase/admin'
import { buildPagination, parsePagination } from '@/lib/admin-pagination'
import { parseWalletSummary } from '@/lib/wallet'
import { getTronNetwork, isTronTestnet } from '@/lib/server/tron/config'
import { DEFAULT_EXPLORER_BASE, loadTronSettings } from '@/lib/server/tron/settings'
import { resolveTronRate } from '@/lib/server/tron/rate'
import { getPublicWallet } from '@/lib/server/tron/wallet'

export const runtime = 'nodejs'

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
  let explorerBase: string | null = null
  if (ruleData.tronEnabled === true) {
    try {
      const network = getTronNetwork()
      const [settings, wallet] = await Promise.all([loadTronSettings(admin), getPublicWallet(admin).catch(() => null)])
      const base = settings?.explorer_base?.trim() || DEFAULT_EXPLORER_BASE[network]
      if (settings) explorerBase = base

      if (!settings || !wallet?.configured || !wallet.key_set) {
        // No payout key (or no settings row): the TRX tab stays hidden.
        tron = { enabled: false, network, testnet: isTronTestnet(), rate: null, error: 'TRX withdrawals are temporarily unavailable.' }
      } else if (settings.paused) {
        // Payouts paused: hide the tab.
        tron = { enabled: false, network, testnet: isTronTestnet(), rate: null, error: 'TRX payouts are paused right now. Try again later.' }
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

  const withdrawalRows = withdrawals.data ?? []
  const tronIds = withdrawalRows.filter((row) => row.method === 'tron').map((row) => row.id as string)
  const tronByWithdrawal = new Map<string, Record<string, unknown>>()
  if (tronIds.length) {
    const { data: items } = await admin
      .from('tron_payout_items')
      .select('withdrawal_id,network,status,address,is_new_address,estimate_trx_sun,final_trx_sun,quote_ngn_per_trx_micro,final_ngn_per_trx_micro,txid,sent_at')
      .in('withdrawal_id', tronIds)
    for (const item of items ?? []) {
      const itemNetwork = (item.network as 'nile' | 'mainnet') || tron.network || 'nile'
      const base = tron.network === itemNetwork || !tron.network
        ? (explorerBase || DEFAULT_EXPLORER_BASE[itemNetwork])
        : DEFAULT_EXPLORER_BASE[itemNetwork]
      const txid = (item.txid as string | null) ?? null
      tronByWithdrawal.set(item.withdrawal_id as string, {
        status: item.status,
        network: item.network,
        address: item.address,
        is_new_address: Boolean(item.is_new_address),
        estimate_trx_sun: item.estimate_trx_sun != null ? String(item.estimate_trx_sun) : null,
        final_trx_sun: item.final_trx_sun != null ? String(item.final_trx_sun) : null,
        ngn_per_trx_micro: item.final_ngn_per_trx_micro != null ? Number(item.final_ngn_per_trx_micro) : item.quote_ngn_per_trx_micro != null ? Number(item.quote_ngn_per_trx_micro) : null,
        txid,
        explorer_url: txid ? `${base}${encodeURIComponent(txid)}` : null,
      })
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
    explorer_base: explorerBase,
    bank_account: saved,
    history: {
      rows: (ledger.data ?? []).map((row) => ({ ...row, description: row.note, reference: row.source_reference })),
      pagination: buildPagination(page, pageSize, ledger.count ?? 0),
    },
    withdrawals: {
      rows: withdrawalRows.map((row) => ({
        ...row,
        amount: row.amount_naira,
        fee: row.fee_naira,
        reason: row.reject_reason,
        expected_at: null,
        tron: tronByWithdrawal.get(row.id as string) ?? null,
      })),
      pagination: buildPagination(page, pageSize, withdrawals.count ?? 0),
    },
    source_cards: sourceCards,
  })
}
