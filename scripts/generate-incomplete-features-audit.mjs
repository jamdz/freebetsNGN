#!/usr/bin/env node
// One-off generator for docs/incomplete-features-audit.{md,pdf}.
// Audit-only tool: reads nothing at runtime from the app, writes only the two report files.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import PDFDocument from 'pdfkit'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const OUT_DIR = path.join(ROOT, 'docs')
const FONT_DIR = path.join(ROOT, 'node_modules', 'dejavu-fonts-ttf', 'ttf')
const FONT_REGULAR = path.join(FONT_DIR, 'DejaVuSans.ttf')
const FONT_BOLD = path.join(FONT_DIR, 'DejaVuSans-Bold.ttf')

const AUDIT = {
  project: 'FreeBetsNGN',
  repo: 'github.com/jamdz/freebetsNGN',
  branch: 'main (default branch)',
  commit: '1343b63e28c3374128e32ac6caa341aa0b4d3d87',
  shortCommit: '1343b63',
  commitDate: '2026-12-27 15:45:32 UTC',
  commitSubject: 'Merge pull request #34 from jamdz/v0/separate-origin-ad-frame',
  auditDate: '2026-12-28',
  scope: 'Static source review of app/, components/, lib/, proxy.ts, supabase/, docs/, tests/, scripts/ and project config. No application code, configuration, tests, migrations or environment variables were modified.',
}

const STATUSES = ['Complete', 'Partial', 'Placeholder', 'Missing', 'Broken', 'Unverified']
const IMPACTS = ['Blocker', 'High', 'Medium', 'Low', 'None']

/* ------------------------------------------------------------------ */
/* Findings                                                            */
/* ------------------------------------------------------------------ */

const COLLECTIVE_DB_TABLES = [
  'ad_networks', 'ad_placements', 'admin_sessions', 'admin_users', 'bank_accounts', 'delivery_logs',
  'integration_logs', 'integration_settings', 'legal_pages', 'legal_versions', 'message_templates',
  'notification_outbox', 'phone_otps', 'promo_campaigns', 'referral_program_state', 'referral_settlements',
  'referrals', 'seo_pages', 'site_settings', 'spin_events', 'spin_results', 'user_balances',
  'weekly_leaderboard', 'withdrawals',
]
const COLLECTIVE_DB_RPCS = [
  'admin_referral_program', 'admin_set_referral', 'admin_update_withdrawal', 'apply_offer_postback',
  'consume_rate_limit', 'create_withdrawal', 'end_promo_campaign', 'evaluate_general_referrals',
  'is_user_qualified', 'release_pending_ledger', 'save_bank_account', 'settle_general_referrals',
  'spin_tick', 'spin_user', 'wallet_summary',
]
const PRESENT_DB_TABLES = [
  'app_config', 'audit_log', 'competitions', 'daily_activity', 'devices', 'fixtures', 'fraud_flags',
  'gameweeks', 'league_members', 'leagues', 'predictions', 'prize_awards', 'profiles', 'teams',
  'wallet_ledger', 'weekly_qualification',
]

const adminSections = [
  {
    name: 'Overview',
    findings: [
      {
        id: 'A-01', title: 'Pending withdrawals card is hardcoded to "Not available"',
        status: 'Placeholder', impact: 'High', effort: 'S', external: 'None',
        evidence: [
          'components/admin/overview-panel.tsx:14 - the card list literally ends with [\'Pending withdrawals\', \'Not available\'].',
          'app/api/admin/overview/route.ts:17-26 - the six metric queries and JSON payload contain no withdrawal metric at all.',
        ],
        missing: 'There is no pending-withdrawals metric in the overview API, and the UI card is a fixed string rather than a data binding.',
        completion: 'Add a withdrawals count/sum query (status in pending/approved/processing) to the overview route, return pending_withdrawals, register it in the errors map, and bind the card to the value.',
      },
      {
        id: 'A-02', title: 'Failed overview metrics render as "Not available" with no partial-data warning',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/overview/route.ts:11-15, 26 - metric failures are collected in an errors object and each value becomes null.',
          'components/admin/overview-panel.tsx:8 - display() converts null/undefined to the words "Not available"; the errors object is never rendered.',
        ],
        missing: 'Operators cannot tell a genuine zero from a failed query, and there is no banner naming which metrics failed.',
        completion: 'Render data.errors as a warning banner listing failed metric names, and label the affected cards as partial data.',
      },
    ],
  },
  {
    name: 'Audit log',
    findings: [
      {
        id: 'A-03', title: 'Security-sensitive admin mutations write no audit rows',
        status: 'Partial', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'app/api/admin/security/admins/route.ts:27, 41 - POST (create admin) and PATCH (activate, reset password) contain no writeAudit call anywhere in the file.',
          'app/api/admin/security/sessions/route.ts:30, sessions/[id]/revoke/route.ts:8, sessions/revoke-others (POST), totp/setup/route.ts:10, totp/confirm/route.ts:10 - no writeAudit call in any of these files.',
          'components/admin/admin-console.tsx:31 - the client audit callback passed to panels is previewAudit = () => undefined.',
        ],
        missing: 'Creating admins, resetting admin passwords, activating/deactivating admins, revoking sessions and enabling TOTP leave no trace in audit_log.',
        completion: 'Call writeAudit in every security mutation route with actor, target admin id and redacted details; add tests asserting an audit row per action.',
      },
      {
        id: 'A-04', title: 'Client audit callbacks are no-ops and lib/admin-audit.ts is an unused in-memory store',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/admin/admin-console.tsx:31-32 - previewAudit = () => undefined is passed as the audit prop to Spin, Referrals, Withdrawals, API Configuration, Site settings, Ads and Offers and Email and SMS panels.',
          'lib/admin-audit.ts:2-4 - an in-memory entries array with recordAdminAudit/getAdminAudit; no file imports this module.',
          'Server routes generally do call writeAudit (lib/admin-api.ts), so server-side audit is the real path.',
        ],
        missing: 'The audit prop is decorative; client-side audit calls silently do nothing, which hides the server-side gaps such as A-03.',
        completion: 'Remove the audit prop and the dead module, or replace it with server-recorded actions; document that audit_log is written only by route handlers.',
      },
    ],
  },
  {
    name: 'Fixtures',
    findings: [
      {
        id: 'A-05', title: 'Sync and Bulk CSV controls are disabled placeholders',
        status: 'Placeholder', impact: 'High', effort: 'L', external: 'Football data provider API key and contract',
        evidence: [
          'components/admin/fixtures-panel.tsx:38 - two disabled buttons labelled "Sync - Coming soon" and "Bulk CSV - Coming soon".',
        ],
        missing: 'No fixture synchronisation and no CSV import/export exists; fixture capture is manual and one-by-one.',
        completion: 'Implement the sync endpoint using the football adapter plus a validated CSV upload/export, then wire the buttons with busy and error states.',
      },
      {
        id: 'A-06', title: 'Football provider adapter is a stub (mock in non-production, "todo" in production)',
        status: 'Placeholder', impact: 'Blocker', effort: 'L', external: 'Football data provider API key and contract',
        evidence: [
          'lib/providers/football.ts:3 - returns mode "mock" with a preview fixture when NODE_ENV is not production, then returns { mode: \'todo\' } with a TODO comment for endpoint, auth header, mapping and usage headers.',
          'app/api/admin/integrations/[key]/route.ts:13 - "Test connection" calls syncFixtures, so it exercises the stub.',
        ],
        missing: 'The entire production code path for automated fixture ingestion is unimplemented.',
        completion: 'Choose a provider, implement request/mapping/usage parsing, persist fixtures with conflict rules, and add adapter tests with recorded provider responses.',
      },
      {
        id: 'A-07', title: 'No create-fixture UI even though POST /api/admin/fixtures exists',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/fixtures/route.ts:22 - POST create handler with createSchema (line 6).',
          'components/admin/fixtures-panel.tsx:38 - rendered actions are Edit, Postpone and Void only; no create form or button is rendered.',
        ],
        missing: 'Admins cannot add a fixture from the console, so the existing POST route has no caller.',
        completion: 'Add a create dialog using the catalog (competition, home team, away team) and kickoff time, posting to the existing route.',
      },
      {
        id: 'A-08', title: 'No admin path to create gameweeks or manage competitions and teams',
        status: 'Missing', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'app/api/admin/gameweeks/route.ts:4 - GET only; there is no POST to create a gameweek.',
          'app/api/admin/gameweeks/[id]/route.ts:4 - PATCH only, and it only toggles qualification_waived.',
          'app/api/admin/catalog/route.ts:4 - GET only for competitions and teams.',
          'supabase/seed.sql - gameweek, competitions and teams are created by seed SQL, not by the console.',
        ],
        missing: 'Weekly operations (new gameweek, new competitions or promoted teams) require manual SQL.',
        completion: 'Add a gameweek creation endpoint (or scheduled generator) and CRUD for competitions and teams, with admin UI and audit logging.',
      },
    ],
  },
  {
    name: 'Settlement',
    findings: [
      {
        id: 'A-09', title: 'Settlement preview and score entry are implemented in code',
        status: 'Complete', impact: 'None', effort: 'S', external: 'None (runtime verification pending)',
        evidence: [
          'components/admin/settlement-panel.tsx:26 - posts scores to /api/admin/fixtures/{id}/settle with client-side 0-30 validation and a dry-run preview.',
          'app/api/admin/fixtures/[id]/settle/route.ts:4 - POST handler calling settle_fixture_admin (defined in supabase/migrations/20261020000000_core_backend.sql).',
          'app/api/admin/settlement/route.ts calls admin_fixture_prediction_stats, also defined in the core migration.',
        ],
        missing: 'No incomplete marker found in source review. Runtime behaviour of the RPCs was not executed.',
        completion: 'Not required in code; add an integration test that settles a seeded fixture and asserts prediction points and ledger entries.',
      },
    ],
  },
  {
    name: 'Prizes',
    findings: [
      {
        id: 'A-10', title: 'Prizes panel works but its standings query depends on weekly_leaderboard, which is not in the repo migrations',
        status: 'Partial', impact: 'High', effort: 'S', external: 'None',
        evidence: [
          'components/admin/prizes-panel.tsx:48-51 - refresh qualification, preview payout and run payout are wired.',
          'app/api/admin/prizes/standings/route.ts:4 - queries weekly_leaderboard; that view is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'The database view the standings screen reads from only exists outside the repository.',
        completion: 'Restore the missing migration that defines weekly_leaderboard, then add a CI check that every table/view referenced in code exists after migrations run.',
      },
    ],
  },
  {
    name: 'Spin the Wheel',
    findings: [
      {
        id: 'A-11', title: 'Fraud view is not connected',
        status: 'Placeholder', impact: 'Medium', effort: 'M', external: 'None',
        evidence: [
          'components/admin/spin-panel.tsx:10 - clicking "Fraud view" renders "Not connected yet: device data is not available."',
          'supabase/migrations/20261020000000_core_backend.sql:149, 157 - devices and fraud_flags tables exist, but no spin admin route reads them.',
        ],
        missing: 'No device or IP signal is captured per spin and no fraud list is surfaced.',
        completion: 'Record device fingerprint and IP on spin POST, store flags, and render an event-scoped fraud table from devices/fraud_flags.',
      },
      {
        id: 'A-12', title: 'outstanding_to_settle is hardcoded to 0',
        status: 'Placeholder', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/spin/events/[id]/route.ts:2 - monitor object returns outstanding_to_settle: 0 literally.',
          'components/admin/spin-panel.tsx:10 - the Outstanding metric renders monitor?.outstanding_to_settle ?? 0.',
        ],
        missing: 'The operator monitor always reports zero outstanding spin winnings regardless of data.',
        completion: 'Compute pending spin credits from wallet_ledger (type spin, status pending or unpaid) for the event and return the real sum; add a unit test.',
      },
      {
        id: 'A-13', title: 'No UI to create a spin event although POST /api/admin/spin/events exists',
        status: 'Partial', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'app/api/admin/spin/events/route.ts:6 - POST validates the full event schema and inserts a draft spin_events row.',
          'components/admin/spin-panel.tsx:10 - only lists events, PATCHes actions, and links the winners export; no create or edit form is rendered.',
        ],
        missing: 'Admins cannot create a spin event from the console, so the feature cannot be launched without calling the API directly.',
        completion: 'Add a create/edit form for name, window, spins per user, eligibility, winners target, three fixed prizes, random range, win chance, cap and notify flag.',
      },
      {
        id: 'A-14', title: 'Spin depends on spin_events, spin_results, spin_user and spin_tick, none of which are in the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'M', external: 'None',
        evidence: [
          'app/api/spin/route.ts:13-24 - reads spin_events/spin_results and calls rpc spin_user.',
          'app/api/cron/wallet-release/route.ts:23 - calls rpc spin_tick on every cron run.',
          'Neither table nor either RPC is defined in supabase/migrations (see C-01).',
        ],
        missing: 'Table definitions, the spin RNG/eligibility logic and the settlement tick all live outside the repository.',
        completion: 'Restore the migration and verify per-user limits, prize cap enforcement and winner selection with SQL tests.',
      },
    ],
  },
  {
    name: 'Referrals',
    findings: [
      {
        id: 'A-15', title: 'Referrals admin has no UI for settlement, rule editing, approve/reject, campaign creation or log export',
        status: 'Partial', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'components/admin/referrals-panel.tsx:10 - only calls overview, logs, campaigns (GET), program PATCH (lock/reopen) and campaign PATCH (activate/end).',
          'Unreferenced APIs: app/api/admin/referrals/settle/route.ts:4, rules/route.ts:6, [id]/route.ts:4, campaigns/route.ts:7 (POST) and logs/export/route.ts:2 have no caller in app/ or components/.',
        ],
        missing: 'Five operator workflows exist only as API routes: settling general referrals, editing rules, approving/rejecting individual referrals, creating campaigns and exporting logs.',
        completion: 'Add referrals screen sections or tabs that call these routes, including the AdminPasswordDialog confirmation already used for campaign activate/end.',
      },
      {
        id: 'A-16', title: 'Referral admin APIs depend on tables and RPCs absent from the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'M', external: 'None',
        evidence: [
          'app/api/admin/referrals/overview/route.ts reads referral_program_state, referrals and referral_settlements.',
          'app/api/admin/referrals/campaigns/route.ts:7 writes promo_campaigns; settle route calls settle_general_referrals; program route calls admin_referral_program; [id] route calls admin_set_referral; campaigns/[id] calls end_promo_campaign.',
          'None of these objects are defined in supabase/migrations (see C-01).',
        ],
        missing: 'Referral program storage and state transitions live only in the live database.',
        completion: 'Restore the migration and add SQL tests for referral qualification, crediting and settlement.',
      },
      {
        id: 'A-17', title: 'Promotional campaign attribution is not implemented',
        status: 'Partial', impact: 'Medium', effort: 'M', external: 'None',
        evidence: [
          'components/auth-provider.tsx:41 - signUp sends campaignCode in user metadata.',
          'supabase/migrations/20261020000000_core_backend.sql:288-309 - handle_new_user reads only referralCode and always sets referred_program to general; campaignCode is ignored.',
          'supabase/migrations/20261020000000_core_backend.sql:34 - profiles.promo_campaign_id exists but no code in the repo writes it.',
        ],
        missing: 'Users arriving with a campaign code are attributed to the general program only, so promo campaigns cannot track signups in the repository schema.',
        completion: 'Resolve campaignCode during signup (trigger or route), set promo_campaign_id, insert the promo referral row and test attribution end to end.',
      },
    ],
  },
  {
    name: 'Withdrawals',
    findings: [
      {
        id: 'A-18', title: '"Send now via API" is unavailable and payout modes are hardcoded strings',
        status: 'Placeholder', impact: 'Blocker', effort: 'L', external: 'Airtime VTU and bank transfer provider accounts and contracts',
        evidence: [
          'components/admin/withdrawals-panel.tsx:9 - renders "Payout mode: ... Send now via API: Coming with the API configuration update".',
          'app/api/admin/withdrawals/route.ts:52 - payout_modes is hardcoded to { airtime: "Coming with the API configuration update", bank: "manual" }.',
          'app/api/admin/withdrawals/[id]/action/route.ts:7 - the action schema already accepts send_api and pay_api and calls sendAirtime/sendTransfer, but the panel only sends approve, reject and mark_sent.',
        ],
        missing: 'There is no operator control to trigger provider payouts and no payout mode derived from integration settings.',
        completion: 'After the adapters exist, expose send_api/pay_api with the password dialog, derive payout_modes from integration isActive/mode, and add failure hold/retry states.',
      },
      {
        id: 'A-19', title: 'Airtime and bank provider adapters are stubs with TODO production code',
        status: 'Placeholder', impact: 'Blocker', effort: 'L', external: 'VTU.ng credentials; Paystack/Flutterwave/Monnify keys and transfer approvals',
        evidence: [
          'lib/providers/airtime.ts:3-4 - getBalance returns mode "todo" in production; sendAirtime returns mocked success when NODE_ENV is not production and has TODO production code.',
          'lib/providers/bank.ts:3-4 - verifyAccount returns a development test account outside production; sendTransfer is mocked outside production and has TODO production code.',
        ],
        missing: 'No real airtime disbursement, no bank account verification and no bank transfer call exists.',
        completion: 'Implement both adapters with idempotency keys, timeouts and integration_logs writes; verify the /api/webhooks/bank callback; run sandbox payout tests.',
      },
      {
        id: 'A-20', title: 'No admin UI for bulk approve or withdrawal rules settings',
        status: 'Missing', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/withdrawals/bulk/route.ts:3 - POST bulk approve (up to 50 ids, approve only) has no caller in components/.',
          'app/api/admin/withdrawals/settings/route.ts:8, 16 - GET/PATCH of 11 withdrawal rule keys has no caller in components/.',
        ],
        missing: 'Batch approval and withdrawal limits, fees, cooldowns and pause switches can only be changed through direct API calls.',
        completion: 'Add row selection with a bulk approve action and a withdrawal rules form to the Withdrawals screen; both routes also need writeAudit.',
      },
      {
        id: 'A-21', title: 'Admin password and destructive confirmations use window.prompt / window.confirm',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/admin/withdrawals-panel.tsx:9 - window.prompt for rejection reason, provider reference and admin password.',
          'components/admin/users-panel.tsx:24 - window.prompt for the admin password on reactivation.',
          'components/admin/security-panel.tsx:78-79 - window.prompt for a new admin password and window.confirm for status and session actions.',
          'components/admin/spin-panel.tsx:10 - window.prompt to type END before ending an event.',
          'components/admin/admin-password-dialog.tsx exists and is used by Settings and Referrals, showing the intended pattern.',
        ],
        missing: 'Password entry is unmasked in a browser prompt with no validation feedback and inconsistent UX across panels.',
        completion: 'Replace prompts with AdminPasswordDialog plus inline fields for reason/reference; keep server-side password verification as the authority.',
      },
      {
        id: 'A-22', title: 'Withdrawal admin actions depend on the missing admin_update_withdrawal RPC and withdrawals table',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/withdrawals/[id]/action/route.ts:8 - reads withdrawals, then calls rpc admin_update_withdrawal.',
          'app/api/admin/withdrawals/bulk/route.ts:3 - also calls admin_update_withdrawal.',
          'Neither the table nor the RPC is defined in supabase/migrations (see C-01).',
        ],
        missing: 'The money-state machine for withdrawals is only in the live database.',
        completion: 'Restore the migration and add tests for status transitions, balance holds and ledger consistency.',
      },
    ],
  },
  {
    name: 'API Configuration',
    findings: [
      {
        id: 'A-23', title: 'Integration configuration saves for three providers, but test connections hit stubs and logs are shown for airtime only',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'Provider credentials',
        evidence: [
          'app/api/admin/integrations/[key]/route.ts:9 - schemas exist only for football, airtime and bank_transfer; :12-13 handle PUT and POST test.',
          'components/admin/api-configuration-panel.tsx:11 - the recent-calls list is pinned to /api/admin/integrations/airtime/logs.',
          'Email and SMS are configured in the separate Email and SMS panel, not here.',
        ],
        missing: 'Test connection currently reports stub behaviour (A-06, A-19) and other providers have no visible call history on this screen.',
        completion: 'Show per-key logs (the logs route is generic) and pass real test results once the adapters are implemented.',
      },
    ],
  },
  {
    name: 'Treasury',
    findings: [
      {
        id: 'A-24', title: 'Treasury shows only weekly budget and paused flag; revenue tracking is not connected',
        status: 'Placeholder', impact: 'High', effort: 'L', external: 'Ad network and offerwall revenue data or a manual finance workflow',
        evidence: [
          'components/admin/treasury-panel.tsx:8-9 - fetches /api/admin/settings and renders just weekly_budget_naira and prizes_paused.',
          'app/api/admin/settings/route.ts:13 - the selected columns contain no revenue or payout fields.',
          'components/admin/ads-offers-panel.tsx:135 - "Revenue tracking arrives with the treasury update."',
        ],
        missing: 'No revenue, payout outflow, offer cost, ad income or net margin data exists in the console.',
        completion: 'Define a revenue/outflow model (ad income entries, prize payouts, withdrawal outflows, offer and spin payouts), add read endpoints and build the treasury view with date filters.',
      },
    ],
  },
  {
    name: 'Users',
    findings: [
      {
        id: 'A-25', title: 'Users panel is wired but depends on the user_balances view missing from the repo migrations',
        status: 'Partial', impact: 'High', effort: 'S', external: 'None',
        evidence: [
          'components/admin/users-panel.tsx:20-29 - search, status filter, suspend/ban/reactivate and credit adjustments call /api/admin/users and /api/admin/users/{id}.',
          'app/api/admin/users/route.ts:4 - list query reads user_balances, which is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'The balances view that backs the user list only exists outside the repository.',
        completion: 'Restore the view migration and add a test that the list endpoint returns balances for a seeded user.',
      },
    ],
  },
  {
    name: 'Site settings',
    findings: [
      {
        id: 'A-26', title: 'Preview button opens a URL that always returns 404',
        status: 'Broken', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/admin/site-settings-panel.tsx:9 - Preview runs window.open(\'/admin/site-preview\').',
          'proxy.ts:53 - /admin and /admin/* always return 404.',
          'proxy.ts:54-58 - ADMIN_PATH rewrites to /console-internal/{path}, but the preview page lives at app/admin/site-preview/page.tsx, not app/console-internal/site-preview.',
        ],
        missing: 'Draft preview is unreachable at any configured path, and the button also does not save pending draft changes first.',
        completion: 'Move the preview page under app/console-internal/site-preview, open ${ADMIN_PATH}/site-preview, and save or pass the draft before rendering.',
      },
      {
        id: 'A-27', title: 'Site settings, SEO and legal editor depend on tables missing from the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/site/settings/route.ts:7-8 - reads and writes site_settings.',
          'app/api/admin/site/seo/route.ts writes seo_pages; app/api/admin/site/legal/[slug]/route.ts writes legal_pages and legal_versions.',
          'None of these tables are defined in supabase/migrations (see C-01).',
        ],
        missing: 'Site content management only works against the live database.',
        completion: 'Restore the admin config tables migration and seed the legal pages and site settings defaults.',
      },
    ],
  },
  {
    name: 'Ads and Offers',
    findings: [
      {
        id: 'A-28', title: 'Reporting tab is a placeholder',
        status: 'Placeholder', impact: 'Medium', effort: 'M', external: 'Ad network revenue reporting or manual entries',
        evidence: [
          'components/admin/ads-offers-panel.tsx:135 - the reporting tab renders only the sentence "Revenue tracking arrives with the treasury update."',
        ],
        missing: 'There is no ad revenue entry, report or reconciliation screen.',
        completion: 'Implement the shared revenue ledger and reporting view (same backend as A-24), including offerwall payout totals.',
      },
      {
        id: 'A-29', title: 'AdGem reversal / chargeback handling is a TODO',
        status: 'Partial', impact: 'Medium', effort: 'M', external: 'AdGem documentation or contract confirming reversal events',
        evidence: [
          'app/api/postbacks/[provider]/route.ts:76-77 - comment states AdGem v2/v3 postbacks define no reversal signal, followed by "TODO: Add reverse_offer handling if AdGem documents a supported reversal event."',
        ],
        missing: 'A reversed offer cannot be clawed back automatically.',
        completion: 'When AdGem documents a reversal event, add a handler that reverses the ledger entry; until then add a manual admin adjustment playbook.',
      },
      {
        id: 'A-30', title: 'Hardcoded third-party ad tags, CSP hosts and two ad service-worker files bypass admin ad controls and consent',
        status: 'Partial', impact: 'High', effort: 'S', external: 'Confirmation of which ad networks are contractually active',
        evidence: [
          'app/layout.tsx:14 - a hardcoded <meta name="monetag"> and a quge5.com script tag are injected on every page in the root layout.',
          'lib/csp.mjs:23-25 - hardcoded ad script hosts (quge5.com, boroka.org, b3mny.com, auqot.com, ekhay.com), image host static.nresystems.com and connect hosts 6opo.com and usrpubtrck.com.',
          'public/5gvci-ad-service-worker.js:1-5 and ./sw-NVyQY.js in the repo root - ad service worker stubs that import https://5gvci.com/act/files/service-worker.min.js.',
          'components/ads/AdManager.tsx:85, 102 - consent gating exists only for scripts rendered by AdManager, not for the root-layout tags.',
        ],
        missing: 'These scripts are outside ad_networks/ad_placements, are not gated by the consent banner, and cannot be changed from the console; tests/ad-frame-security.test.mjs:53 asserts static.nresystems.com is absent from the ad-frame route while lib/csp.mjs still allowlists it.',
        completion: 'Remove hardcoded tags and hosts, migrate any retained network to the admin-managed snippet with AD_SCRIPT_HOSTS and consent gating, delete the rogue service workers, and update the CSP test.',
      },
      {
        id: 'A-31', title: 'Ads settings depend on ad_networks and ad_placements, which are not in the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'lib/server/ads.ts:39-40 - reads ad_networks and ad_placements.',
          'app/api/admin/ads/networks/route.ts:48 - GET reads ad_networks; placements route reads ad_placements.',
          'Neither table is defined in supabase/migrations (see C-01).',
        ],
        missing: 'The ads module cannot load or save its configuration from a clean database.',
        completion: 'Restore the admin config tables migration with defaults matching lib/server/ads.ts.',
      },
    ],
  },
  {
    name: 'Email and SMS',
    findings: [
      {
        id: 'A-32', title: 'Messaging panel is fully wired but depends on tables missing from the repo migrations',
        status: 'Partial', impact: 'High', effort: 'S', external: 'SMTP and SMS provider credentials',
        evidence: [
          'components/admin/communications-panel.tsx - tabs for providers, templates and delivery logs calling all /api/admin/messaging/* routes.',
          'lib/notifications.ts:49-50 - inserts into notification_outbox; lib/providers/email.ts:41-43 writes delivery_logs; templates route uses message_templates.',
          'notification_outbox, message_templates, delivery_logs and integration_settings are not defined in supabase/migrations (see C-01).',
        ],
        missing: 'Email delivery, templates and delivery history cannot work against a database built from this repository.',
        completion: 'Restore the migration that creates notification_outbox, message_templates, delivery_logs and integration_settings.',
      },
      {
        id: 'A-33', title: 'Notifications are email-only; SMS is used solely for OTP despite the "Email and SMS" label',
        status: 'Partial', impact: 'Medium', effort: 'M', external: 'SMS provider sender ID and pricing',
        evidence: [
          'lib/notifications.ts:7-8 - ten outbox events (withdrawals, account status, spin win, prize won, referral credit).',
          'lib/notifications.ts:50 - every outbox row is inserted with channel: \'email\'.',
          'lib/providers/sms.ts:33 sendVerificationSms is referenced only by app/api/verification/phone/route.ts:6.',
        ],
        missing: 'No SMS notification channel exists for outbox events even though the admin panel is named Email and SMS.',
        completion: 'Add per-event channel selection and an SMS sender for outbox rows with the same caps and logging, or relabel the console area to clarify SMS is verification-only.',
      },
    ],
  },
  {
    name: 'Settings',
    findings: [
      {
        id: 'A-34', title: 'Withdrawal rules and general referral rules cannot be edited from Settings',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/admin/settings-panel.tsx:16-21 - form covers points, boosters, streak, prize tiers, minimum predictions, qualification rules, weekly budget and prizes_paused.',
          'app/api/admin/settings/route.ts:4-12 - PUT schema excludes withdrawal_rules and general_referral_rules even though :13 selects them.',
          'Dedicated rules APIs exist for referrals (rules/route.ts:6) and withdrawals (withdrawals/settings/route.ts:16) but have no UI.',
        ],
        missing: 'Changing withdrawal limits, fees, cooldowns or general referral rules requires calling APIs directly.',
        completion: 'Add validated sections for both rule sets to Settings (with password confirmation), or link to the new Referrals and Withdrawals rule screens.',
      },
    ],
  },
  {
    name: 'Security',
    findings: [
      {
        id: 'A-35', title: 'Security panel depends on admin_users and admin_sessions tables missing from the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'components/admin/security-panel.tsx:78-79 - administrator list, session revoke and TOTP setup/confirm are wired.',
          'app/api/admin/security/admins/route.ts:27, 41 and sessions/route.ts:30 read admin_users and admin_sessions.',
          'lib/admin-auth.ts reads and writes admin_sessions and admin_users; neither table is defined in supabase/migrations (see C-01).',
        ],
        missing: 'Admin accounts, sessions and TOTP secrets have no schema in the repository.',
        completion: 'Restore the migration, verify the totp_secret_ciphertext column exists, and add a test that admin login and session revocation work on a migrated database.',
      },
    ],
  },
  {
    name: 'Admin shell and access',
    findings: [
      {
        id: 'A-36', title: 'Admin console is reachable only when ADMIN_PATH is set; /admin and /console-internal always 404',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'proxy.ts:51-58 - if ADMIN_PATH is unset, adminPath is null and no rewrite happens; /admin, /admin/*, /console-internal and /console-internal/* always return 404.',
          'app/console-internal/page.tsx:5-7 - renders AdminConsole only through the rewrite.',
        ],
        missing: 'A deployment without ADMIN_PATH has no reachable admin console, and the preview link hardcodes /admin (A-26).',
        completion: 'Document ADMIN_PATH as required, add a startup/build-time warning when it is missing, and derive all admin console links from it.',
      },
    ],
  },
]

const userSections = [
  {
    name: 'Landing',
    findings: [
      {
        id: 'U-01', title: 'Landing page renders published site settings and public prize rules',
        status: 'Complete', impact: 'None', effort: 'S', external: 'None (runtime verification pending)',
        evidence: [
          'app/page.tsx:6-7 - loads settings, SEO row and public rules, then renders LandingPage.',
          'components/landing-page.tsx:8 - renders weekly prize tiers from rules.prizeTiers.',
        ],
        missing: 'No incomplete marker found in source review.',
        completion: 'Not required in code; verify rendered copy against published legal and prize content.',
      },
    ],
  },
  {
    name: 'Signup',
    findings: [
      {
        id: 'U-02', title: 'Signup email redirect falls back to a development environment variable',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/auth-provider.tsx:41 - emailRedirectTo uses NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL ?? `${window.location.origin}/auth/callback`.',
          '.env.example:16 - only NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL is documented; NEXT_PUBLIC_SITE_URL is used in app/layout.tsx:12 but missing from .env.example.',
        ],
        missing: 'A production build that still has the development redirect variable set sends confirmation links to the wrong host, and there is no canonical site URL in the callback path.',
        completion: 'Build the redirect from NEXT_PUBLIC_SITE_URL in production, restrict the dev variable to non-production, and document both.',
      },
      {
        id: 'U-03', title: 'Signup form and Supabase signUp are wired with profile metadata',
        status: 'Complete', impact: 'None', effort: 'S', external: 'Supabase Auth project configuration',
        evidence: [
          'components/auth-forms.tsx:20 - zod-validated form with email, nickname, Nigerian phone (+234), password, referral code, 18+ and terms checkboxes.',
          'components/auth-provider.tsx:41 - signUp passes nickname, phone, referralCode and campaignCode metadata and routes to /verify.',
          'supabase/migrations/20261020000000_core_backend.sql:288 - handle_new_user creates the profile row from metadata.',
        ],
        missing: 'No incomplete marker in code; campaign attribution itself is incomplete (A-17).',
        completion: 'Not required in code beyond A-17; verify email delivery and profile trigger in a staging project.',
      },
    ],
  },
  {
    name: 'Login',
    findings: [
      {
        id: 'U-04', title: 'Login works, but resolve-identifier discloses account existence, email and status to unauthenticated callers',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/auth/resolve-identifier/route.ts:16-23 - accepts email, phone or nickname and returns { email, status, deactivatedAt }.',
          'components/auth-provider.tsx:42 - calls this endpoint before signInWithPassword and separately rejects banned/suspended accounts.',
          'proxy.ts:21 - the route is covered by the auth rate-limit policy, which itself depends on the missing consume_rate_limit RPC (C-02).',
        ],
        missing: 'Anyone can map a nickname, phone or email to an account email and status; the lookup is also a separate request from the password check.',
        completion: 'Perform identifier resolution inside the sign-in flow, return a single generic error for unknown/banned/suspended accounts, and never return the email or status.',
      },
    ],
  },
  {
    name: 'Email verification',
    findings: [
      {
        id: 'U-05', title: 'Email verification page and resend flow are wired to Supabase Auth',
        status: 'Complete', impact: 'None', effort: 'S', external: 'Supabase Auth SMTP configuration',
        evidence: [
          'app/verify/page.tsx:1 and app/verify/email/page.tsx:17-21 - resend uses supabase.auth.resend({ type: signup }).',
          'components/auth-forms.tsx:22 - VerifyForm handles email step and calls auth.resend.',
        ],
        missing: 'No incomplete marker in code; actual email delivery depends on Supabase project SMTP settings outside the repo.',
        completion: 'Not required in code; confirm SMTP and redirect allow-list in Supabase.',
      },
    ],
  },
  {
    name: 'Phone verification',
    findings: [
      {
        id: 'U-06', title: 'Non-production always uses a fixed mock OTP (123456) and returns it in the API response; ALLOW_MOCK_OTP is never read',
        status: 'Partial', impact: 'High', effort: 'S', external: 'SMS provider credentials',
        evidence: [
          'app/api/verification/phone/route.ts:9 - MOCK_OTP_ENABLED = process.env.NODE_ENV !== \'production\'.',
          'app/api/verification/phone/route.ts:28, 56 - mock bypasses SMS integration checks and sets code to \'123456\'.',
          'app/api/verification/phone/route.ts:75 - response includes developmentCode whenever mock is true.',
          '.env.example:26-27 - documents ALLOW_MOCK_OTP with a warning, but no source file reads that variable.',
        ],
        missing: 'Any preview or staging deployment running with NODE_ENV other than production accepts and prints a fixed OTP, and operators relying on .env.example will believe opt-in is required.',
        completion: 'Gate mock OTP on ALLOW_MOCK_OTP === \'true\' AND NODE_ENV !== \'production\'; never return the code unless explicitly enabled; log a boot warning; update .env.example.',
      },
      {
        id: 'U-07', title: 'Phone verification depends on the phone_otps table, which is not in the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'app/api/verification/phone/route.ts:45 - cooldown and daily cap queries read phone_otps.',
          'app/api/auth/verify-phone/route.ts:23 - verify queries phone_otps and hashes codes with OTP_HASH_SECRET.',
          'phone_otps is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'OTP issuance, cooldown, attempt limits and consumption have no schema in the repository.',
        completion: 'Restore the phone_otps migration and add tests for expiry, attempt lockout and single-use codes.',
      },
    ],
  },
  {
    name: 'Forgot and reset password',
    findings: [
      {
        id: 'U-08', title: 'Forgot and reset password forms are implemented with Supabase Auth',
        status: 'Complete', impact: 'None', effort: 'S', external: 'Supabase Auth SMTP configuration',
        evidence: [
          'components/auth-forms.tsx:23-39 - resetPasswordForEmail with redirectTo /auth/callback?next=/reset-password.',
          'components/auth-forms.tsx:56-82 - updateUser({ password }) after the recovery session is established.',
          'app/forgot-password/page.tsx:1-2 and app/reset-password/page.tsx:1-5 mount the forms.',
        ],
        missing: 'No incomplete marker in code; runtime depends on Supabase Auth redirect allow-list and email delivery.',
        completion: 'Not required in code; verify the callback exchange on staging.',
      },
    ],
  },
  {
    name: 'Home',
    findings: [
      {
        id: 'U-09', title: 'Qualification tracker always renders 7 days, hardcodes fixtures to 0 and ignores minFixturesForDayToCount',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/qualification-tracker.tsx:19 - Array.from({ length: 7 }) regardless of configured window.',
          'components/freebet/qualification-tracker.tsx:25 - returned Day objects always set fixtures: 0.',
          'supabase/migrations/20261020000000_core_backend.sql:210 - defaults are minActiveDays 6, minPredictionsPerActiveDay 4, minFixturesForDayToCount 4.',
        ],
        missing: 'The tracker can show "done" days that the qualification RPC would reject for insufficient fixtures, and it cannot represent rules needing more than 7 days.',
        completion: 'Derive the day strip from the active window and rule values, load per-day fixture counts from daily_activity/fixtures, and reflect the fixture threshold in each day state.',
      },
      {
        id: 'U-10', title: 'Greeting is always "Good morning"',
        status: 'Partial', impact: 'Low', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/prediction-workspace.tsx:32 - hardcoded "Good morning, {nickname}".',
        ],
        missing: 'Time-of-day greeting is static.',
        completion: 'Compute the greeting in Africa/Lagos time or remove it.',
      },
    ],
  },
  {
    name: 'Fixtures',
    findings: [
      {
        id: 'U-11', title: 'Fixtures browser with day/competition filters and prediction sheet is implemented',
        status: 'Complete', impact: 'None', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/prediction-workspace.tsx:33 - FixturesBrowser loads /api/read-model?resource=fixtures, filters by day and competition, opens PredictionSheet.',
          'app/fixtures/page.tsx:16-19 - mounts FixturesBrowser.',
        ],
        missing: 'No incomplete marker in code; runtime depends on fixture data and read-model RPCs/views.',
        completion: 'Not required in code; verify with seeded fixtures.',
      },
    ],
  },
  {
    name: 'Predictions',
    findings: [
      {
        id: 'U-12', title: 'Predictions history page (pending/settled tabs and summary) is implemented',
        status: 'Complete', impact: 'None', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/real-predictions-page.tsx:18-25 - loads /api/read-model?resource=predictions and renders pending/settled tabs with points, exact and correct counts.',
          'app/predictions/page.tsx:1 - mounts RealPredictionsPage.',
        ],
        missing: 'No incomplete marker in code; points depend on settlement (A-09).',
        completion: 'Not required in code; verify after a settled fixture.',
      },
    ],
  },
  {
    name: 'Leaderboard',
    findings: [
      {
        id: 'U-13', title: 'Prize ranks are computed but never used in the leaderboard UI',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/real-leaderboard-page.tsx:15 - const prizeRanks = new Set(...(data.prizeTiers)) is never referenced afterwards.',
          'components/freebet/real-leaderboard-page.tsx:16 - rows render rank, points, exact scores and correct results only; no prize amount or prize-position cue.',
          'app/api/read-model/route.ts:75, 92, 113 - the API does return prizeTiers.',
        ],
        missing: 'Users cannot see which ranks win prizes or how much, even though the data is loaded.',
        completion: 'Show the prize amount for rows whose rank is in prizeRanks and add a tier legend; remove the unused set.',
      },
      {
        id: 'U-14', title: 'Leaderboard reads the weekly_leaderboard view, which is missing from the repo migrations',
        status: 'Partial', impact: 'High', effort: 'S', external: 'None',
        evidence: [
          'app/api/read-model/route.ts:49 - supabase.from(\'weekly_leaderboard\').select(...).',
          'weekly_leaderboard is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'The leaderboard query has no schema in the repository.',
        completion: 'Restore the view migration and test weekly, monthly and all-time aggregation.',
      },
    ],
  },
  {
    name: 'Rewards',
    findings: [
      {
        id: 'U-15', title: 'Rewards history ignores API pagination and filters only the first page client-side',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/rewards-workspace.tsx:12 - useSWR(\'/api/rewards\') without page parameters; filter is applied to the returned rows in the browser.',
          'app/api/rewards/route.ts:8-13 - returns page_size 10 by default with buildPagination for both history and withdrawals.',
        ],
        missing: 'Users with more than 10 ledger rows or withdrawals cannot see older records, and the type filter hides rather than queries.',
        completion: 'Add page controls per table and pass page, page_size and type to /api/rewards (the API already supports them).',
      },
      {
        id: 'U-16', title: 'No bank-account management, and the bank withdrawal form accepts a typed account with name_match hardcoded to true',
        status: 'Partial', impact: 'High', effort: 'M', external: 'Bank account verification provider',
        evidence: [
          'components/freebet/withdrawal-center.tsx:10 - bank name, account number and account name are free-text inputs and the request body hardcodes name_match: true.',
          'app/api/bank-account/route.ts and app/api/bank-account/verify/route.ts exist but are not referenced anywhere in app/ or components/.',
          'lib/providers/bank.ts:3 - verifyAccount is a development stub and TODO in production.',
          'app/api/rewards/route.ts:10 - bank_accounts is read for display, but no UI saves one.',
        ],
        missing: 'Users cannot save or verify a bank account, and the withdrawal form can submit an unverified account with a forced name match.',
        completion: 'Add bank account capture in Profile/Rewards backed by the save_bank_account RPC and verification adapter, enforce verified + name match + cooldown server-side, and remove the hardcoded flag.',
      },
      {
        id: 'U-17', title: 'Rewards and withdrawals depend on RPCs and tables missing from the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'M', external: 'None',
        evidence: [
          'app/api/rewards/route.ts:10-13 - calls wallet_summary and is_user_qualified and reads bank_accounts and withdrawals.',
          'app/api/withdrawals/route.ts uses create_withdrawal; app/api/cron/wallet-release/route.ts uses release_pending_ledger.',
          'None of these objects are defined in supabase/migrations (see C-01).',
        ],
        missing: 'Balance calculation, qualification gating, withdrawal creation and pending-credit release live only in the live database.',
        completion: 'Restore the money features migration and add SQL tests for ledger integrity, idempotency and balance release.',
      },
    ],
  },
  {
    name: 'Earn',
    findings: [
      {
        id: 'U-18', title: 'Earn page shows hardcoded demo offers, referral count, earnings and streak',
        status: 'Placeholder', impact: 'High', effort: 'M', external: 'Offerwall provider configuration',
        evidence: [
          'components/freebet/earn-workspace.tsx:15 - renders Offer "Quick survey" (150) and Offer "Try a new app" (300); "Your referrals" value is the literal 4; "Total earned" is formatNaira(150); the 7-day streak fills 4 days via index < 4.',
          'components/freebet/earn-workspace.tsx:16 - Offer is a static display component not backed by any API.',
          'Only /api/referrals/me is fetched on this page (line 15).',
        ],
        missing: 'Fabricated offer, count, earnings and streak values are presented to users as real account data.',
        completion: 'Remove demo offers or label them as examples; load referral count and earnings from an API summary and streak from profile.streak_count or daily_activity.',
      },
    ],
  },
  {
    name: 'Referrals',
    findings: [
      {
        id: 'U-19', title: 'Referral hub is wired but depends on tables and RPCs missing from the repo migrations',
        status: 'Partial', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'components/freebet/referral-hub.tsx:13 - general/promo tabs, balances, link sharing and referral log from /api/referrals/me.',
          'app/api/referrals/me/route.ts reads referrals, promo_campaigns and referral_program_state.',
          'These tables are not defined in supabase/migrations (see C-01).',
        ],
        missing: 'Referral links, balances and logs have no schema in the repository.',
        completion: 'Restore the migration and test qualification evaluation and crediting.',
      },
    ],
  },
  {
    name: 'Spin',
    findings: [
      {
        id: 'U-20', title: 'Spin page depends on missing schema/RPCs and cannot be launched because no admin event creation UI exists',
        status: 'Partial', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'components/freebet/spin-wheel.tsx:10 - wheel segments are eight static alternating labels "Prize" and "Try again"; rotation uses server segmentIndex.',
          'app/api/spin/route.ts:13-24 - depends on spin_events, spin_results and spin_user (all absent from repo migrations, see A-14).',
          'components/admin/spin-panel.tsx:10 - no event creation form (A-13).',
        ],
        missing: 'There is no supported path from a clean deployment to a live spin event, and the wheel visuals do not reflect real prize amounts.',
        completion: 'Restore the spin migration, add the admin create UI, and derive segment labels/amounts from the event configuration.',
      },
    ],
  },
  {
    name: 'Profile',
    findings: [
      {
        id: 'U-21', title: 'Profile is read-only: no editing for nickname, phone, email, password or bank account',
        status: 'Missing', impact: 'High', effort: 'M', external: 'None',
        evidence: [
          'app/profile/page.tsx:27 - renders Account (nickname, phone, email, referral code), Weekly points history, Prize wins, Qualification history and Danger zone.',
          'app/profile/page.tsx:23 - the only actions are logout (header) and deactivate.',
          'No API route exists to update nickname, phone or email; app/api/bank-account/route.ts has no UI caller.',
        ],
        missing: 'Users cannot correct a phone number (which blocks phone verification and withdrawals) or change their bank account or password from the app.',
        completion: 'Add profile edit endpoints and forms with re-authentication for sensitive fields, phone change triggering re-verification, password change, and the bank account section.',
      },
      {
        id: 'U-22', title: 'Prize wins read awarded_at while the API returns created_at',
        status: 'Broken', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/profile/page.tsx:27 - Prize wins rows render row.awarded_at.',
          'app/api/read-model/route.ts:122 - prize_awards select returns id, gameweek_id, rank, amount_naira, created_at, gameweeks(...) with no awarded_at field.',
        ],
        missing: 'The award date cell always falls back to its empty state because the field name does not exist in the response.',
        completion: 'Read row.created_at (or alias it as awarded_at in the read model) and add a schema contract test between API and page.',
      },
    ],
  },
  {
    name: 'Legal pages',
    findings: [
      {
        id: 'U-23', title: 'Legal pages render admin content or fallback copy, but their tables are missing from the repo migrations',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'Review by a qualified Nigerian lawyer',
        evidence: [
          'components/legal/legal-page.tsx:5 - renders published_content when present, otherwise the fallback children, and shows a draft banner when show_draft_banner is true.',
          'app/terms/page.tsx:6-9 - fallback terms copy is inline in source.',
          'lib/server/site-content.ts reads legal_pages, which is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'Legal content cannot be stored or versioned from a clean database, and the inline fallback has not been legally reviewed (draft banner text says so).',
        completion: 'Restore the legal tables, seed approved content, have counsel review it, then clear show_draft_banner.',
      },
    ],
  },
  {
    name: 'PWA and offline',
    findings: [
      {
        id: 'U-24', title: 'PWA manifest, offline fallback and service-worker registration are implemented',
        status: 'Complete', impact: 'None', effort: 'S', external: 'None',
        evidence: [
          'app/manifest.ts:4-19 - name, colours and icons from settings.',
          'public/sw.js:1-20 - caches /offline.html and serves it when a navigation request fails.',
          'components/pwa-registration.tsx:7 - registers /sw.js only in production; app/layout.tsx:14 mounts it.',
          'app/layout.tsx:13 - viewport themeColor is hardcoded #22c55e instead of following settings.',
        ],
        missing: 'No functional gap in the offline shell; theme colour is out of sync with manifest themeColor and unrelated ad service-worker files exist in the repo (A-30).',
        completion: 'Align viewport themeColor with settings and delete the unrelated ad service-worker files; verify offline behaviour on a production build.',
      },
    ],
  },
  {
    name: 'Notifications and navigation',
    findings: [
      {
        id: 'U-25', title: 'Notification bell has no handler and no backing API',
        status: 'Placeholder', impact: 'Medium', effort: 'M', external: 'None',
        evidence: [
          'components/freebet/app-shell.tsx:49 - <Button aria-label="Notifications" variant="ghost" size="icon"><Bell /></Button> has no onClick.',
          'No /api/notifications route exists in app/api.',
        ],
        missing: 'The bell is inert and there is no in-app notification feed (only email outbox rows).',
        completion: 'Add a notifications table/API and dropdown panel, or remove the bell until the feature is built.',
      },
      {
        id: 'U-26', title: 'Header wallet balance always renders zero because the status API does not return a balance',
        status: 'Broken', impact: 'High', effort: 'S', external: 'None',
        evidence: [
          'components/freebet/app-shell.tsx:47 - formatNaira(user?.rewardBalanceNaira ?? 0).',
          'app/api/auth/status/route.ts:11 - profile select returns id, nickname, email, phone, email_verified, phone_verified, status, deactivated_at, streak_count, last_visit_date, boosters_bonus; no balance field.',
          'components/auth-provider.tsx:7, 21 - Credentials type declares rewardBalanceNaira but loadStatus never maps any balance.',
        ],
        missing: 'Every logged-in user sees a zero wallet in the header regardless of their actual reward credits.',
        completion: 'Return the available balance from wallet_summary in /api/auth/status (or fetch a wallet endpoint in AppShell) and map it to rewardBalanceNaira.',
      },
      {
        id: 'U-27', title: 'Mobile bottom navigation omits Spin and Earn',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'lib/config.ts:13 - NAV_ITEMS is Home, Fixtures, Leaderboard, Rewards, Profile.',
          'components/freebet/app-shell.tsx:57-62 - mobile nav renders NAV_ITEMS only.',
          'components/freebet/app-shell.tsx:50 - header links for Spin and Earn exist but are hidden below the sm breakpoint.',
        ],
        missing: 'Mobile users have no navigation entry to Spin or Earn.',
        completion: 'Add Spin and Earn to the mobile navigation or an overflow menu.',
      },
    ],
  },
]

const crossSections = [
  {
    name: 'Database and migrations',
    findings: [
      {
        id: 'C-01', title: '24 tables and 15 RPCs used by app code are not defined in the repo migrations',
        status: 'Partial', impact: 'Blocker', effort: 'L', external: 'Access to the live Supabase schema to export the missing migrations',
        evidence: [
          'supabase/migrations/docs/sql-order.md:12-16 - lists 20261028000000_money_features.sql, 20261029000000_admin_config_tables.sql and 20261030000000_rate_limits_and_storage.sql as "intentionally not included here".',
          'Only seven migration files exist in supabase/migrations; they define ' + PRESENT_DB_TABLES.length + ' tables: ' + PRESENT_DB_TABLES.join(', ') + '.',
          'Tables referenced in code but absent from migrations (24): ' + COLLECTIVE_DB_TABLES.join(', ') + '.',
          'RPCs referenced in code but absent from migrations (15): ' + COLLECTIVE_DB_RPCS.join(', ') + '.',
          'RPCs defined and used: admin_fixture_prediction_stats, compute_weekly_qualification, record_prediction_activity, void_fixture_admin, weekly_payout_admin, weekly_payout_candidates.',
        ],
        missing: 'Core money, referral, spin, messaging, site content, ads, admin security and rate-limiting schema and functions are outside version control, so a clean environment cannot run the app.',
        completion: 'Export the three missing migrations from the live project, commit them, rebuild a database from scratch, and add CI that applies all migrations and fails when a queried table or RPC is undefined.',
      },
      {
        id: 'C-02', title: 'Rate limiting fails closed with 503 on every protected route when consume_rate_limit is missing',
        status: 'Partial', impact: 'Blocker', effort: 'S', external: 'None',
        evidence: [
          'lib/server/rate-limit.ts:16-23 - calls rpc consume_rate_limit and returns HTTP 503 whenever the call errors or returns falsy data.',
          'proxy.ts:9-23 - policies cover /api/admin/login, /api/predictions, /api/withdrawals, /api/spin, /api/visit, /api/bank-account*, /api/verification/*, /api/auth/* and /api/postbacks/*.',
          'consume_rate_limit is not defined in supabase/migrations (see C-01).',
        ],
        missing: 'Without the missing migration, normal auth, prediction, withdrawal and verification requests fail before reaching their handlers.',
        completion: 'Restore the rate-limits migration and add a smoke test that a first request to /api/auth/status or /api/predictions returns a non-503 response.',
      },
    ],
  },
  {
    name: 'Integrations',
    findings: [
      {
        id: 'C-03', title: 'Three provider adapters are stubs; email, SMS, ad snippets and AdGem postback are implemented in code',
        status: 'Partial', impact: 'High', effort: 'L', external: 'Football, airtime and bank provider accounts and contracts',
        evidence: [
          'Stubs: lib/providers/football.ts:3, lib/providers/airtime.ts:3-4, lib/providers/bank.ts:3-4 (details in A-06, A-19).',
          'Implemented in code: lib/providers/email.ts (nodemailer SMTP with caps), lib/providers/sms.ts (Termii-style /api/sms/send and /api/get-balance), lib/server/ad-snippets.ts (sanitised snippet parsing), lib/server/adgem-postback.ts and app/api/postbacks/[provider]/route.ts.',
          'Integration settings are encrypted at rest (lib/server/secrets.ts) but stored in integration_settings, which is missing from migrations (C-01).',
          'Not verifiable: provider accounts, credentials and contract terms.',
        ],
        missing: 'Automated fixtures and real payouts are impossible until the three adapters exist; every other provider call depends on the missing schema.',
        completion: 'Prioritize adapters per the build order, implement sandbox tests for each, and confirm provider credentials are provisioned in Vercel.',
      },
    ],
  },
  {
    name: 'Production readiness and security',
    findings: [
      {
        id: 'C-04', title: 'Admin login still logs temporary credential diagnostics (TODO-remove)',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'app/api/admin/login/route.ts:38-50 - "TODO-remove: temporary auth-path diagnostics" logs VERCEL_ENV, NODE_ENV, helper flags, hash source/format validity, admin row counts and TOTP presence on failed logins.',
          'No credential values are logged, but the block is marked temporary and runs on every failed production login.',
        ],
        missing: 'Temporary diagnostic logging left in the production auth path.',
        completion: 'Remove the diagnostics block once admin login is stable and keep one generic failure log line.',
      },
      {
        id: 'C-05', title: 'Root metadata sets noindex for every route that does not override it',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'Owner decision on launch SEO',
        evidence: [
          'app/layout.tsx:12 - robots: { index: false, follow: false } in generateMetadata.',
          'app/page.tsx:6 and app/terms/page.tsx:6 override robots per page; app/login, app/signup, app/verify and app/leaderboard do not.',
          'app/robots.ts:2 disallows /admin, /api, /login, /signup, /rewards, /profile, /predictions, /spin, /leaderboard; it does not reference ADMIN_PATH.',
        ],
        missing: 'Public pages without their own metadata stay noindex, and the robots disallow list protects the literal /admin path rather than the configured admin path.',
        completion: 'Decide launch policy; default public pages to indexable, keep noindex on authenticated routes, and derive the admin disallow from ADMIN_PATH.',
      },
      {
        id: 'C-06', title: 'Environment documentation gaps and one phantom variable',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          '.env.example:26-27 documents ALLOW_MOCK_OTP, which no source file reads (the code uses NODE_ENV only - U-06).',
          'Used in code but missing from .env.example: ADGEM_POSTBACK_KEY, ADMIN_PASSWORD_HASH_B64, AD_FRAME_ORIGIN, AD_FRAME_SECRET, AD_SCRIPT_HOSTS, NEXT_PUBLIC_SITE_URL.',
          'References: lib/admin-auth.ts:88 (ADMIN_PASSWORD_HASH_B64), app/api/postbacks/[provider]/route.ts (ADGEM_POSTBACK_KEY), lib/server/ad-frame-token.ts (AD_FRAME_SECRET), app/ad-frame/route.ts (AD_FRAME_ORIGIN), app/api/admin/ads/diagnostics/route.ts (AD_SCRIPT_HOSTS), app/layout.tsx:12 (NEXT_PUBLIC_SITE_URL).',
        ],
        missing: 'Operators cannot configure the admin, ad-frame, CSP and postback features from the example file, and are told a mock-OTP switch exists when it does not.',
        completion: 'Document every process.env reference with required/optional, environment scope and purpose; remove the phantom variable.',
      },
    ],
  },
  {
    name: 'Testing',
    findings: [
      {
        id: 'C-07', title: 'Tests cover only ad-frame, CSP and admin preview session logic; no tests exist for money flows, auth, predictions or referrals',
        status: 'Partial', impact: 'High', effort: 'L', external: 'None',
        evidence: [
          'package.json test script: node --experimental-strip-types --test tests/*.test.mjs.',
          'tests/ has five files: ad-frame-security, ad-frame-token, admin-auth-preview, csp-report-utils, csp. Running pnpm test on the audited commit passed 26 of 26 tests.',
          'No test file references withdrawals, wallet_ledger, settlement, prizes, referrals, spin, predictions, OTP verification or notifications.',
          'scripts/test-ad-pages.ts, test-ad-snippets.ts and test-adgem-postback.ts are manual scripts not referenced by package.json.',
        ],
        missing: 'The highest-risk code paths (money, payouts, settlement, referral qualification, OTP) have no automated verification and several depend on untracked SQL.',
        completion: 'Add unit tests for pure helpers and SQL/RPC integration tests against a Supabase branch database for ledger, withdrawal, settlement, referral, spin and OTP flows; run them in CI.',
      },
    ],
  },
  {
    name: 'Observability',
    findings: [
      {
        id: 'C-08', title: 'No error tracking or alerting; failures are only written to console and admin audit has gaps',
        status: 'Partial', impact: 'Medium', effort: 'M', external: 'Optional error-monitoring service',
        evidence: [
          'Console-only error handling across routes, for example app/api/admin/overview/route.ts:14 and app/api/admin/login/route.ts:39.',
          'package.json has no error-tracking or OpenTelemetry dependency; @vercel/analytics is the only telemetry package.',
          'Audit coverage gaps: security mutations and withdrawal bulk/settings routes do not call writeAudit (A-03, A-20).',
          'Existing signals: audit_log, integration_logs and /api/csp-report, with cron routes /api/cron/qualification and /api/cron/wallet-release in vercel.json.',
        ],
        missing: 'Cron failures, provider failures and 5xx spikes have no alerting, and some privileged actions are not audited.',
        completion: 'Add an error-monitoring SDK with alerts on cron and provider errors, surface CSP reports, and close the audit gaps.',
      },
    ],
  },
  {
    name: 'Dead code and orphan endpoints',
    findings: [
      {
        id: 'C-09', title: 'Unused modules and mock artifacts remain in the repository',
        status: 'Partial', impact: 'Low', effort: 'S', external: 'None',
        evidence: [
          'No imports found for components/freebet/design-system.tsx, lib/types.ts, components/freebet/live-read-model.tsx or lib/admin-audit.ts (1-4).',
          'public/placeholder-logo.png, placeholder-logo.svg, placeholder-user.jpg, placeholder.jpg and placeholder.svg are unreferenced assets.',
          'sw-NVyQY.js in the repository root and public/5gvci-ad-service-worker.js are ad-network service-worker files (see A-30).',
        ],
        missing: 'Dead mock modules and third-party service-worker stubs create confusion about what is live.',
        completion: 'Delete or wire the unused modules and assets, remove the rogue service workers, and add a lint rule that flags unreferenced modules.',
      },
      {
        id: 'C-10', title: 'Several API routes have no UI caller',
        status: 'Partial', impact: 'Medium', effort: 'S', external: 'None',
        evidence: [
          'No references in app/ or components/ for: app/api/bank-account/route.ts, app/api/bank-account/verify/route.ts.',
          'Admin routes without a caller: referrals/settle/route.ts:4, referrals/rules/route.ts:6, referrals/[id]/route.ts:4, referrals/logs/export/route.ts:2, withdrawals/bulk/route.ts:3, withdrawals/settings/route.ts:8, fixtures/route.ts:22 (POST), spin/events/route.ts:6 (POST).',
          'Excluded because they are invoked externally or by infrastructure: /api/cron/*, /api/webhooks/bank, /api/auth/callback, /api/postbacks/*, /api/csp-report.',
        ],
        missing: 'Capabilities exist server-side but cannot be used by operators or users.',
        completion: 'Pair each orphan route with a screen (see A-07, A-13, A-15, A-20, U-16) or delete it; add a route-to-UI checklist to PR review.',
      },
    ],
  },
]

const topBlockers = [
  { rank: 1, ids: ['C-01'], title: 'Missing database migrations', why: '24 tables and 15 RPCs used by code are not in supabase/migrations; a clean database cannot run money, spin, referrals, messaging, ads, site content, admin security or rate limits.' },
  { rank: 2, ids: ['C-02'], title: 'Rate limiting fails closed', why: 'consume_rate_limit is missing, so every rate-limited route (admin login, auth, predictions, withdrawals, spin, OTP) returns 503.' },
  { rank: 3, ids: ['A-18', 'A-19'], title: 'Automated payouts unavailable', why: 'Airtime and bank adapters are TODO stubs, "Send now via API" is disabled, and payout modes are hardcoded strings.' },
  { rank: 4, ids: ['A-06', 'A-05'], title: 'No fixture ingestion', why: 'Football adapter returns mode "todo" in production and Sync/Bulk CSV are disabled, so fixtures enter by hand.' },
  { rank: 5, ids: ['A-13', 'A-14'], title: 'Spin the Wheel cannot launch', why: 'No admin UI to create an event (POST exists) and spin tables/RPCs are absent from migrations.' },
  { rank: 6, ids: ['A-15', 'A-16'], title: 'Referral operations incomplete', why: 'Settlement, rule editing, approve/reject, campaign creation and export have APIs but no UI, on top of missing referral schema.' },
  { rank: 7, ids: ['U-17', 'A-22'], title: 'Wallet and withdrawal core missing from repo', why: 'wallet_summary, is_user_qualified, create_withdrawal, admin_update_withdrawal and related tables are not versioned.' },
  { rank: 8, ids: ['U-26'], title: 'Wallet balance always shows zero', why: '/api/auth/status returns no balance field while the header reads user.rewardBalanceNaira.' },
  { rank: 9, ids: ['U-18'], title: 'Earn page shows fabricated account data', why: 'Demo offers, referral count 4, total earned NGN 150 and a 4-of-7 streak are hardcoded.' },
  { rank: 10, ids: ['U-06'], title: 'Mock OTP auto-enabled outside production', why: 'Any non-production environment accepts fixed code 123456 and returns it; ALLOW_MOCK_OTP is documented but unread.' },
]

const phases = [
  {
    name: 'Phase 0 - Unblock the database',
    goal: 'Make a clean environment runnable and verifiable.',
    items: ['C-01 Restore the three missing migrations and run them from scratch', 'C-02 Confirm consume_rate_limit and all RPC signatures match callers', 'C-07 Add migration smoke tests'],
    depends: 'No dependencies. Everything else depends on this phase.',
  },
  {
    name: 'Phase 1 - Money integrity and payouts',
    goal: 'Users can earn, see balances and withdraw; admins can pay or reject safely.',
    items: ['A-19 Implement airtime and bank adapters', 'A-18 Expose send_api/pay_api and derive payout modes', 'A-20, A-21 Bulk approve, rules UI and password dialogs', 'A-22 Verify withdrawal RPC behaviour', 'U-17 Verify wallet and withdrawal RPCs', 'U-16 Bank account capture and verification', 'U-26 Fix header balance', 'U-15 Pagination on rewards', 'A-10, A-25 Verify prizes and users views', 'A-03 Audit security mutations'],
    depends: 'Phase 0; provider credentials for airtime and bank verification.',
  },
  {
    name: 'Phase 2 - Revenue and acquisition features',
    goal: 'Fixtures, spin and referral programs are operable end to end.',
    items: ['A-06, A-05 Football adapter plus Sync and CSV', 'A-07 Create-fixture UI', 'A-08 Gameweek and catalog management', 'A-13, A-11, A-12 Spin create UI, fraud view and outstanding metric', 'A-15, A-16 Referrals admin workflows', 'A-17 Promo campaign attribution (U-02 signup prerequisite)'],
    depends: 'Phase 0; football provider contract; decision on promo campaign launch.',
  },
  {
    name: 'Phase 3 - User-facing completeness and trust',
    goal: 'No fabricated data or dead affordances in the user dashboard.',
    items: ['U-18 Replace Earn demo data with real values', 'U-21 Profile editing and password change', 'U-22 Fix award date field', 'U-09 Qualification tracker accuracy', 'U-13 Leaderboard prize display', 'U-25 Notification bell or removal', 'U-27 Mobile navigation', 'U-20 Spin page polish', 'A-26 Fix site preview route'],
    depends: 'Phase 0; Phase 1 for balance and withdrawal values; Phase 2 for spin.',
  },
  {
    name: 'Phase 4 - Governance, reporting and hardening',
    goal: 'Operator visibility, auditability and launch hygiene.',
    items: ['A-24, A-28 Revenue tracking and ads reporting', 'A-29 AdGem reversal handling', 'A-30 Remove hardcoded ad tags, CSP hosts and rogue service workers', 'A-23 Integration logs per provider', 'A-33 SMS notification channel or relabel', 'A-34 Rule editing in Settings', 'A-35 Admin security schema verification', 'C-04 Remove login diagnostics', 'C-05 SEO policy', 'C-06 Env documentation', 'C-07 Expand test coverage', 'C-08 Monitoring and alerts', 'C-09, C-10 Dead code and orphan route cleanup'],
    depends: 'Phases 0-2 for adapters and data; finance decision for revenue sources.',
  },
]

const completeItems = [
  'A-09 Settlement preview and score entry wired to defined RPCs (runtime not executed).',
  'U-01 Landing page renders published settings and public prize rules.',
  'U-03 Signup form and Supabase signUp with profile metadata and trigger.',
  'U-05 Email verification page and resend flow.',
  'U-08 Forgot and reset password forms using Supabase Auth recovery.',
  'U-11 Fixtures browser with filters and prediction sheet.',
  'U-12 Predictions history page with pending/settled tabs.',
  'U-24 PWA manifest, offline page, service worker registration and offline fallback.',
  'Also verified as present and wired in code (status Partial only because of missing schema or noted gaps): Overview cards and recent activity, Audit log filters and detail dialog, Fixtures edit/postpone/void, Prizes qualification refresh and payout preview, Users search and credit adjustments, Settings editor with password dialog, Security admin/session/TOTP controls, Email and SMS providers/templates/logs/test, Ads networks/placements diagnostics, admin login with preview-environment guard (covered by passing tests/admin-auth-preview.test.mjs), security headers and CSP in next.config.mjs, cron authentication with CRON_SECRET in both cron routes, phone OTP hashing with OTP_HASH_SECRET, withdrawal idempotency key header in the user withdrawal form.',
]

const openQuestions = [
  'Where are migrations 20261028000000_money_features.sql, 20261029000000_admin_config_tables.sql and 20261030000000_rate_limits_and_storage.sql? Can they be committed to this repository, and who owns them?',
  'Which airtime VTU and bank transfer providers are contracted, and who holds production credentials? Is automated payout approved for launch, or should manual mark-as-sent be the launch path (in which case A-18 is a Phase 4 item)?',
  'Which football data provider is selected, and is the contract signed?',
  'Revenue tracking (A-24, A-28): should figures be pulled from A-ADS, Adsterra, AdCash and AdGem APIs, or entered manually by finance? Who reconciles them?',
  'Should the public site be indexable at launch? The root layout currently sets noindex for routes without page-level overrides (C-05).',
  'Are the hardcoded Monetag/quge5 tags, CSP host allowlist and 5gvci service-worker files intentional legacy integrations, or should they be removed in favour of admin-managed snippets (A-30)?',
  'Is a fixed mock OTP acceptable for preview environments only (opt-in via ALLOW_MOCK_OTP), and which environments count as preview (U-06)?',
  'What is the intended scope of the notification bell: in-app feed, or should it be removed until email notifications are live (U-25)?',
  'Are promotional referral campaigns launching at launch? If not, is hiding campaign creation acceptable while the API remains (A-15, A-17)?',
  'Who owns legal content review and effective dates for terms, privacy, prize rules and responsible play (U-23)?',
  'Confirm that admin access is intentionally limited to the secret ADMIN_PATH and that the value is set in Vercel; should there be a fallback access path (A-36)?',
  'Current default qualification rules require 6 active days with 4 fixtures per day; should the Home tracker show 7 calendar days or the configured active-day window (U-09)?',
]

const notVerifiable = [
  'Actual Supabase schema, applied migrations, RLS policies, views, triggers and stored data in the live project.',
  'Supabase Auth configuration: SMTP delivery, email confirmation settings, redirect allow-list, and whether confirmation emails arrive.',
  'Third-party accounts and credentials: football data provider, VTU.ng airtime, bank transfer provider, SMS sender ID and balance, SMTP mailbox, A-ADS, Adsterra, AdCash, AdGem, Monetag/quge5/5gvci.',
  'Runtime behaviour of RPCs and triggers: settlement, weekly payout, qualification computation, spin RNG, withdrawal state machine, ledger release, rate limiting.',
  'Vercel project settings: ADMIN_PATH, AD_FRAME_ORIGIN, AD_FRAME_SECRET, AD_SCRIPT_HOSTS, CRON_SECRET, NEXT_PUBLIC_SITE_URL and cron execution history.',
  'Whether the deployed CSP headers are applied as expected on Vercel and whether /api/csp-report receives violations.',
  'Actual ad revenue, postback delivery, offerwall completion and reconciliation.',
  'PWA offline behaviour and installability on real mobile browsers.',
  'Email/SMS deliverability and template rendering in a real client.',
  'Browser-level UX in the live app; this review did not execute the application or drive the UI.',
]

const methodNotes = [
  'Audited branch: ' + AUDIT.branch + '. Audited commit: ' + AUDIT.commit + ' (' + AUDIT.commitDate + ', "' + AUDIT.commitSubject + '").',
  'Evidence was collected by reading source files and running read-only searches across app/, components/, lib/, proxy.ts, supabase/, docs/, tests/, scripts/, package.json, vercel.json, next.config.mjs and .env.example.',
  'Database cross-check: every .from(\'table\') and .rpc(\'name\') call in app/, components/ and lib/ was compared against CREATE TABLE and CREATE FUNCTION statements in supabase/migrations/*.sql.',
  'The existing test suite was executed with pnpm test on the audited commit: 26 tests passed, 0 failed.',
  'Status meanings: Complete = no incomplete marker found in source; Partial = implemented with confirmed gaps or missing schema; Placeholder = visible placeholder, mock, TODO or hardcoded fake value; Missing = no implementation found; Broken = implemented but provably non-functional or mismatched; Unverified = could not be determined from source.',
  'Impact: Blocker = prevents launch or a core money flow; High = major feature unusable or misleading; Medium = limited functionality or notable risk; Low = cosmetic or cleanup. Effort: S = small, M = medium, L = large. Effort is a relative size, not a time estimate.',
  'Evidence citations are file:line as written in the audited commit. Many files are authored as very few long lines, so a single line number may cover a whole component.',
  'Limits: no application runtime, database, provider account or Vercel environment was accessed. "Complete" means no incomplete marker was found in code, not that the feature was observed working.',
]

/* ------------------------------------------------------------------ */
/* Derived stats                                                       */
/* ------------------------------------------------------------------ */

const allFindings = [
  ...adminSections.flatMap((s) => s.findings.map((f) => ({ ...f, area: 'Admin', section: s.name }))),
  ...userSections.flatMap((s) => s.findings.map((f) => ({ ...f, area: 'User', section: s.name }))),
  ...crossSections.flatMap((s) => s.findings.map((f) => ({ ...f, area: 'Cross-cutting', section: s.name }))),
]

const statusCounts = Object.fromEntries(STATUSES.map((s) => [s, allFindings.filter((f) => f.status === s).length]))
const impactCounts = Object.fromEntries(IMPACTS.map((s) => [s, allFindings.filter((f) => f.impact === s).length]))

/* ------------------------------------------------------------------ */
/* Section tree                                                        */
/* ------------------------------------------------------------------ */

const mainSections = [
  { key: 'exec', number: '1', title: 'Executive summary', subsections: [] },
  { key: 'method', number: '2', title: 'Method and limits', subsections: [] },
  { key: 'admin', number: '3', title: 'Admin dashboard', subsections: adminSections.map((s) => ({ key: 'admin/' + s.name, title: s.name })) },
  { key: 'user', number: '4', title: 'User dashboard', subsections: userSections.map((s) => ({ key: 'user/' + s.name, title: s.name })) },
  { key: 'cross', number: '5', title: 'Cross-cutting concerns', subsections: crossSections.map((s) => ({ key: 'cross/' + s.name, title: s.name })) },
  { key: 'phases', number: '6', title: 'Recommended build order', subsections: phases.map((p, i) => ({ key: 'phase/' + i, title: p.name })) },
  { key: 'complete', number: '7', title: 'Items checked and found complete', subsections: [] },
  { key: 'questions', number: '8', title: 'Open questions for owner decisions', subsections: [] },
  { key: 'unverifiable', number: '9', title: 'Not verifiable from source', subsections: [] },
]

/* ------------------------------------------------------------------ */
/* Markdown                                                           */
/* ------------------------------------------------------------------ */

function mdEscape(text) {
  return String(text).replace(/\|/g, '\\|')
}

function buildMarkdown() {
  const lines = []
  const p = (s = '') => lines.push(s)

  p('# FreeBetsNGN - Incomplete Features Audit')
  p()
  p('**Report type:** Read-only audit of incomplete, placeholder, mocked, broken or unimplemented features. No application code was changed.')
  p()
  p('| Field | Value |')
  p('| --- | --- |')
  p('| Repository | ' + AUDIT.repo + ' |')
  p('| Audited branch | main (default branch) |')
  p('| Audited commit | `' + AUDIT.commit + '` |')
  p('| Commit date | ' + AUDIT.commitDate + ' |')
  p('| Commit subject | ' + mdEscape(AUDIT.commitSubject) + ' |')
  p('| Audit date | ' + AUDIT.auditDate + ' |')
  p('| Scope | ' + mdEscape(AUDIT.scope) + ' |')
  p()
  p('## 1. Executive summary')
  p()
  p('The audit recorded **' + allFindings.length + '** findings: **' + allFindings.filter((f) => f.area === 'Admin').length + '** in the admin dashboard, **' + allFindings.filter((f) => f.area === 'User').length + '** in the user dashboard and **' + allFindings.filter((f) => f.area === 'Cross-cutting').length + '** cross-cutting.')
  p()
  p('The single largest theme is that a large part of the application depends on database objects (24 tables and 15 RPCs) that are not present in `supabase/migrations`; `supabase/migrations/docs/sql-order.md` itself says three migrations are intentionally not included. Everything financial, the spin wheel, referrals, messaging, ads settings, site content and admin security depends on those missing objects. The second theme is that several high-visibility screens present placeholders or fabricated data (Earn, header wallet balance, Spin fraud/outstanding, Treasury, ads reporting, fixtures Sync/CSV). The third is missing operator UI for APIs that already exist (referrals settlement/rules/approval, spin event creation, bulk withdrawals, bank account management).')
  p()
  p('### Totals by status')
  p()
  p('| Status | Findings | Share |')
  p('| --- | ---: | ---: |')
  for (const s of STATUSES) {
    p('| ' + s + ' | ' + statusCounts[s] + ' | ' + (statusCounts[s] / allFindings.length * 100).toFixed(1) + '% |')
  }
  p('| **Total** | **' + allFindings.length + '** | **100%** |')
  p()
  p('### Totals by impact')
  p()
  p('| Impact | Findings |')
  p('| --- | ---: |')
  for (const s of IMPACTS) p('| ' + s + ' | ' + impactCounts[s] + ' |')
  p()
  p('### Top 10 launch blockers')
  p()
  p('| # | Finding(s) | Blocker | Why it blocks launch |')
  p('| ---: | --- | --- | --- |')
  for (const b of topBlockers) p('| ' + b.rank + ' | ' + b.ids.join(', ') + ' | ' + mdEscape(b.title) + ' | ' + mdEscape(b.why) + ' |')
  p()
  p('Also in the High tier and worth scheduling early: A-30 (hardcoded third-party ad tags, CSP hosts and two ad service-worker files bypass admin controls and consent), A-03 (security-sensitive admin mutations are not written to the audit log), U-16 (bank withdrawal accepts an unverified account with `name_match` hardcoded true) and A-26 (Site settings Preview always 404s).')
  p()

  p('## 2. Method and limits')
  p()
  for (const n of methodNotes) p('- ' + n)
  p()

  const areaBlock = (title, number, areas, data, keyPrefix) => {
    p('## ' + number + '. ' + title)
    p()
    let n = 0
    for (const sec of data) {
      n += 1
      p('### ' + number + '.' + n + ' ' + sec.name)
      p()
      for (const f of sec.findings) {
        p('#### ' + f.id + ' - ' + f.title)
        p()
        p('**Status:** ' + f.status + ' | **Impact:** ' + f.impact + ' | **Effort:** ' + f.effort + ' | **External dependency:** ' + f.external)
        p()
        p('**Evidence**')
        for (const e of f.evidence) p('- ' + e)
        p()
        p('**What is missing:** ' + f.missing)
        p()
        p('**How to complete it:** ' + f.completion)
        p()
      }
    }
  }

  areaBlock('Admin dashboard', 3, 'Admin', adminSections, 'admin')
  areaBlock('User dashboard', 4, 'User', userSections, 'user')
  areaBlock('Cross-cutting concerns', 5, 'Cross', crossSections, 'cross')

  p('## 6. Recommended build order')
  p()
  for (const [pi, ph] of phases.entries()) {
    p('### 6.' + (pi + 1) + ' ' + ph.name)
    p()
    p('**Goal:** ' + ph.goal)
    p()
    p('**Items**')
    for (const it of ph.items) p('- ' + it)
    p()
    p('**Dependencies:** ' + ph.depends)
    p()
  }

  p('## 7. Items checked and found complete')
  p()
  p('These features were reviewed and no incomplete marker was found in source. "Complete" is not a runtime guarantee; see section 9.')
  p()
  for (const it of completeItems) p('- ' + it)
  p()
  p('Complete findings by record: ' + allFindings.filter((f) => f.status === 'Complete').map((f) => f.id).join(', ') + '.')
  p()

  p('## 8. Open questions for owner decisions')
  p()
  openQuestions.forEach((q, i) => p((i + 1) + '. ' + q))
  p()

  p('## 9. Not verifiable from source')
  p()
  for (const n of notVerifiable) p('- ' + n)
  p()

  p('---')
  p('Generated by `scripts/generate-incomplete-features-audit.mjs` from commit `' + AUDIT.shortCommit + '` on ' + AUDIT.auditDate + '. Audit only; no application code was modified.')
  p()

  return lines.join('\n')
}

/* ------------------------------------------------------------------ */
/* PDF                                                                */
/* ------------------------------------------------------------------ */

const PAGE = { w: 595.28, h: 841.89 }
const MARGIN = { top: 58, bottom: 58, left: 46, right: 46 }
const CONTENT_W = PAGE.w - MARGIN.left - MARGIN.right
const HEADER_Y = 30
const FOOTER_Y = PAGE.h - 34

const C = {
  ink: '#111827', body: '#1f2937', muted: '#4b5563', faint: '#6b7280',
  line: '#d1d5db', rule: '#e5e7eb', accent: '#0b5d3b', accentSoft: '#e8f2ee',
  panel: '#f8fafc', coverBg: '#0b2f24', white: '#ffffff', coverMuted: '#b7d3c7',
}
const STATUS_STYLE = {
  Complete: { bg: '#e3f4e8', fg: '#14532d', border: '#86c99b' },
  Partial: { bg: '#fef3c7', fg: '#78350f', border: '#e3bd4c' },
  Placeholder: { bg: '#ffe4e6', fg: '#881337', border: '#e58ea0' },
  Missing: { bg: '#fee2e2', fg: '#7f1d1d', border: '#e39b9b' },
  Broken: { bg: '#ffedd5', fg: '#7c2d12', border: '#e0a273' },
  Unverified: { bg: '#e5e7eb', fg: '#1f2937', border: '#a8b0ba' },
}

const FONT_EMBEDDED = fs.existsSync(FONT_REGULAR) && fs.existsSync(FONT_BOLD)
function pdfSafe(text) {
  const base = String(text)
    .replace(/→/g, ' to ')
    .replace(/←/g, ' from ')
    .replace(/≥/g, '>=')
    .replace(/≤/g, '<=')
    .replace(/[✓✔]/g, '')
    .replace(/\u00a0/g, ' ')
  return FONT_EMBEDDED ? base : base.replace(/₦/g, 'NGN ')
}

function buildPdf(tocPages, collectInto) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: MARGIN.top, bottom: MARGIN.bottom, left: MARGIN.left, right: MARGIN.right },
      bufferPages: true,
      info: {
        Title: 'FreeBetsNGN - Incomplete Features Audit',
        Author: 'v0 audit',
        Subject: 'Incomplete, placeholder, mocked, broken or unimplemented features - main@' + AUDIT.shortCommit,
      },
    })
    const chunks = []
    doc.on('data', (c) => chunks.push(c))
    doc.on('end', () => resolve(Buffer.concat(chunks)))
    doc.on('error', reject)

    // Embed a portable sans font under the Helvetica aliases so the PDF renders
    // identically in every viewer and can carry the Naira sign.
    if (fs.existsSync(FONT_REGULAR) && fs.existsSync(FONT_BOLD)) {
      doc.registerFont('Helvetica', FONT_REGULAR)
      doc.registerFont('Helvetica-Bold', FONT_BOLD)
    }

    const collected = collectInto ?? null

    const font = (name, size, color = C.body) => {
      doc.font(name).fontSize(size).fillColor(color)
    }
    const text = (str, x, y, opts = {}) => {
      const o = { width: opts.width ?? CONTENT_W, align: opts.align ?? 'left', lineGap: opts.lineGap ?? 1.5, ...opts }
      delete o.x; delete o.y
      font(o.font ?? 'Helvetica', o.size ?? 9.5, o.color ?? C.body)
      doc.text(pdfSafe(str), x, y, o)
      return doc.y
    }
    const measure = (str, width, o = {}) => {
      font(o.font ?? 'Helvetica', o.size ?? 9.5, o.color ?? C.body)
      return doc.heightOfString(pdfSafe(str), { width, lineGap: o.lineGap ?? 1.5, ...o })
    }
    // PDFKit's `doc.page` is a page object, so track the page number ourselves.
    // Bottom margin is set to 0 on every page so PDFKit never inserts surprise pages;
    // page breaks happen only through ensure() and explicit section starts.
    let pageNum = 1
    doc.page.margins.bottom = 0

    const ensure = (h) => {
      if (doc.y + h + 4 > PAGE.h - MARGIN.bottom) {
        doc.addPage()
      }
    }
    const record = (key) => {
      if (collected && key && collected[key] === undefined) collected[key] = pageNum
    }

    doc.on('pageAdded', () => {
      pageNum += 1
      doc.page.margins.bottom = 0
      drawChrome()
    })
    function drawChrome() {
      if (pageNum === 1) return
      // header
      font('Helvetica', 7.5, C.faint)
      doc.text('FreeBetsNGN - Incomplete Features Audit (read-only)', MARGIN.left, HEADER_Y - 8, { lineBreak: false })
      const rightHead = 'main @ ' + AUDIT.shortCommit
      const rhW = doc.widthOfString(rightHead)
      doc.text(rightHead, PAGE.w - MARGIN.right - rhW, HEADER_Y - 8, { lineBreak: false })
      doc.moveTo(MARGIN.left, HEADER_Y + 4).lineTo(PAGE.w - MARGIN.right, HEADER_Y + 4).lineWidth(0.5).strokeColor(C.rule).stroke()
      // footer
      font('Helvetica', 7.5, C.faint)
      doc.text('Audit date ' + AUDIT.auditDate + ' - internal use', MARGIN.left, FOOTER_Y, { lineBreak: false })
      const pageLabel = 'Page ' + pageNum
      const plW = doc.widthOfString(pageLabel)
      doc.text(pageLabel, PAGE.w - MARGIN.right - plW, FOOTER_Y, { lineBreak: false })
      doc.x = MARGIN.left
      doc.y = MARGIN.top
    }

    const startBodyPage = () => {
      doc.addPage()
      doc.x = MARGIN.left
      doc.y = MARGIN.top
    }

    /* ---------- Cover ---------- */
    doc.rect(0, 0, PAGE.w, PAGE.h).fill(C.coverBg)
    doc.rect(0, 0, 14, PAGE.h).fill('#f2c14e')
    font('Helvetica-Bold', 10, C.coverMuted)
    doc.text('FREE BET NGN  /  READ-ONLY AUDIT', 60, 86, { lineBreak: false })
    font('Helvetica-Bold', 34, C.white)
    doc.text('Incomplete Features', 60, 170, { width: PAGE.w - 120, lineHeight: 40 })
    doc.text('Audit', 60, 214, { width: PAGE.w - 120, lineHeight: 40 })
    font('Helvetica', 13, C.coverMuted)
    doc.text('Admin dashboard, user dashboard and cross-cutting gaps', 60, 278, { width: PAGE.w - 138 })
    doc.text('in the FreeBetsNGN web application', 60, 296, { width: PAGE.w - 138 })
    doc.moveTo(60, 346).lineTo(PAGE.w - 60, 346).lineWidth(0.8).strokeColor('#3f6b5c').stroke()

    const coverRows = [
      ['Repository', AUDIT.repo],
      ['Audited branch', 'main (default branch)'],
      ['Audited commit', AUDIT.commit],
      ['Commit date', AUDIT.commitDate],
      ['Commit subject', AUDIT.commitSubject],
      ['Audit date', AUDIT.auditDate],
      ['Findings recorded', String(allFindings.length) + ' (Admin ' + allFindings.filter((f) => f.area === 'Admin').length + ', User ' + allFindings.filter((f) => f.area === 'User').length + ', Cross-cutting ' + allFindings.filter((f) => f.area === 'Cross-cutting').length + ')'],
    ]
    let cy = 370
    for (const [k, v] of coverRows) {
      font('Helvetica-Bold', 8.5, '#8fb8a8')
      doc.text(k.toUpperCase(), 60, cy, { width: 120, lineBreak: false })
      font('Helvetica', 9.5, C.white)
      doc.text(pdfSafe(v), 188, cy, { width: PAGE.w - 248 })
      const h = Math.max(16, doc.heightOfString(pdfSafe(v), { width: PAGE.w - 248, lineGap: 1 }))
      cy += h + 8
    }
    font('Helvetica', 8.5, C.coverMuted)
    doc.text('Evidence only. Every finding cites file:line in the audited commit. Complete means no incomplete marker was found in source, not that the feature was observed working.', 60, PAGE.h - 150, { width: PAGE.w - 120, lineGap: 2 })
    doc.text('Audit only - no application code, config, tests, migrations or environment variables were modified.', 60, PAGE.h - 96, { width: PAGE.w - 120, lineGap: 2 })

    /* ---------- Table of contents ---------- */
    startBodyPage()
    font('Helvetica-Bold', 20, C.ink)
    doc.text('Contents', MARGIN.left, MARGIN.top, { lineBreak: false })
    font('Helvetica', 9, C.muted)
    doc.text('Section and subsection page numbers', MARGIN.left, MARGIN.top + 28, { lineBreak: false })
    doc.y = MARGIN.top + 56

    const tocEntries = []
    for (const m of mainSections) {
      tocEntries.push({ label: m.number + '. ' + m.title, key: m.key, bold: true, indent: 0 })
      for (const s of m.subsections) {
        const num = (() => {
          const idx = m.subsections.findIndex((x) => x.key === s.key)
          return m.number + '.' + (idx + 1)
        })()
        tocEntries.push({ label: num + ' ' + s.title, key: s.key, bold: false, indent: 14 })
      }
    }
    const half = Math.ceil(tocEntries.length / 2)
    const colW = (CONTENT_W - 18) / 2
    const startY = MARGIN.top + 54
    for (let col = 0; col < 2; col++) {
      const slice = col === 0 ? tocEntries.slice(0, half) : tocEntries.slice(half)
      let y = startY
      const x = MARGIN.left + col * (colW + 18)
      for (const e of slice) {
        const raw = tocPages ? (tocPages[e.key] ?? '') : ''
        const right = String(raw)
        const labelMax = colW - 20
        const size = e.bold ? 8.2 : 7.6
        const labelText = e.label.length > 54 ? e.label.slice(0, 51) + '...' : e.label
        font(e.bold ? 'Helvetica-Bold' : 'Helvetica', size, e.bold ? C.ink : C.muted)
        const labelH = doc.heightOfString(pdfSafe(labelText), { width: labelMax, lineGap: 0.4 })
        doc.text(pdfSafe(labelText), x + e.indent, y, { width: labelMax, lineGap: 0.4 })
        font('Helvetica-Bold', size, e.bold ? C.ink : C.muted)
        const rw = doc.widthOfString(right)
        doc.text(right, x + colW - rw, y, { lineBreak: false })
        y += Math.max(10.4, labelH + 1.6)
      }
    }
    doc.y = PAGE.h - MARGIN.bottom

    /* ---------- Body helpers ---------- */
    const h1 = (num, title, key) => {
      startBodyPage()
      record(key)
      doc.x = MARGIN.left
      font('Helvetica-Bold', 8.5, C.accent)
      doc.text((num ? num + ' / ' : '') + 'SECTION', MARGIN.left, doc.y, { lineBreak: false, characterSpacing: 1.2 })
      doc.y += 14
      font('Helvetica-Bold', 18, C.ink)
      doc.text(pdfSafe(title), MARGIN.left, doc.y, { width: CONTENT_W })
      doc.y += 6
      doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.w - MARGIN.right, doc.y).lineWidth(1.4).strokeColor(C.accent).stroke()
      doc.y += 14
    }
    // Subsection headings are held until the first finding card is placed so a heading
    // can never be orphaned at the bottom of a page.
    let pendingHeading = null
    const drawH2 = (h) => {
      record(h.key)
      if (doc.y > MARGIN.top + 2) doc.y += 6
      font('Helvetica-Bold', 12.8, C.ink)
      doc.text(pdfSafe(h.num + '  ' + h.title), MARGIN.left, doc.y, { width: CONTENT_W })
      doc.y += 4
      doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.w - MARGIN.right, doc.y).lineWidth(0.5).strokeColor(C.line).stroke()
      doc.y += 10
    }
    const h2 = (num, title, key) => {
      pendingHeading = { num, title, key }
    }
    const flushPending = (minRoom = 70) => {
      if (!pendingHeading) return
      ensure(minRoom)
      drawH2(pendingHeading)
      pendingHeading = null
    }

    const paragraph = (str, o = {}) => {
      flushPending(60)
      const size = o.size ?? 9.6
      const width = o.width ?? CONTENT_W
      const h = measure(str, width, { size, font: o.font ?? 'Helvetica' }) + (o.after ?? 5)
      ensure(h)
      text(str, MARGIN.left, doc.y, { size, width, font: o.font ?? 'Helvetica', color: o.color ?? C.body, lineGap: o.lineGap ?? 1.6, align: o.align ?? 'left' })
      doc.y += o.after ?? 5
    }

    const bullets = (items, size = 9.1) => {
      flushPending(60)
      for (const it of items) {
        const indent = 11
        const h = measure(it, CONTENT_W - indent - 2, { size }) + 2.5
        ensure(h)
        font('Helvetica', size, C.accent)
        doc.text('•', MARGIN.left + 1, doc.y - 0.5, { lineBreak: false })
        text(it, MARGIN.left + indent, doc.y, { size, width: CONTENT_W - indent, color: C.body, lineGap: 1.4 })
        doc.y += 2.5
      }
    }

    const badge = (label, style) => {
      font('Helvetica-Bold', 7.6, style.fg)
      const tw = doc.widthOfString(label)
      const w = tw + 12
      const h = 14
      return { w, h, draw: (x, y) => {
        doc.roundedRect(x, y, w, h, 3).fillAndStroke(style.bg, style.border)
        font('Helvetica-Bold', 7.6, style.fg)
        doc.text(label, x + 6, y + 4, { lineBreak: false })
      } }
    }

    const table = (headers, widths, rows, opts = {}) => {
      const totalW = widths.reduce((a, b) => a + b, 0)
      const scale = totalW > CONTENT_W ? CONTENT_W / totalW : 1
      const colW = widths.map((w) => w * scale)
      const padX = 5
      const fontSize = opts.size ?? 8.3
      const headH = 20
      const drawHead = () => {
        ensure(headH + 40)
        const y = doc.y
        doc.rect(MARGIN.left, y, CONTENT_W, headH).fill(C.accent)
        let x = MARGIN.left
        headers.forEach((h, i) => {
          font('Helvetica-Bold', 7.8, C.white)
          doc.text(pdfSafe(h), x + padX, y + 6, { width: colW[i] - padX * 2, lineBreak: false, align: opts.align?.[i] ?? 'left' })
          x += colW[i]
        })
        doc.y = y + headH
      }
      drawHead()
      let stripe = false
      const headerLabels = headers
      for (const row of rows) {
        const heights = row.map((cell, i) => {
          const bold = opts.boldCols?.includes(i) || opts.statusCol === i
          return measure(cell, colW[i] - padX * 2 - 2, { size: fontSize, font: bold ? 'Helvetica-Bold' : 'Helvetica' }) + 10
        })
        const rowH = Math.max(17, ...heights)
        if (doc.y + rowH > PAGE.h - MARGIN.bottom) {
          doc.addPage()
          drawHead()
        }
        const y = doc.y
        if (stripe) doc.rect(MARGIN.left, y, CONTENT_W, rowH).fill(C.panel)
        let x = MARGIN.left
        row.forEach((cell, i) => {
          const isStatus = opts.statusCol === i
          const isBold = opts.boldCols?.includes(i)
          const col = isStatus ? (STATUS_STYLE[cell]?.fg ?? C.body) : C.body
          font(isBold || isStatus ? 'Helvetica-Bold' : 'Helvetica', fontSize, col)
          doc.text(pdfSafe(cell), x + padX, y + 4, { width: colW[i] - padX * 2, lineGap: 1, align: opts.align?.[i] ?? 'left' })
          x += colW[i]
        })
        doc.moveTo(MARGIN.left, y + rowH).lineTo(PAGE.w - MARGIN.right, y + rowH).lineWidth(0.4).strokeColor(C.rule).stroke()
        doc.y = y + rowH
        stripe = !stripe
      }
      doc.y += 10
    }

    const findingCard = (f) => {
      const badgeObj = badge(f.status, STATUS_STYLE[f.status] ?? STATUS_STYLE.Unverified)
      const titleW = CONTENT_W - badgeObj.w - 8
      const titleH = measure(f.id + ' - ' + f.title, titleW, { size: 10.6, font: 'Helvetica-Bold' })
      const bodyEstimate = f.evidence.reduce((acc, e) => acc + measure(e, CONTENT_W - 13, { size: 8.7 }) + 4, 0)
        + measure(f.missing, CONTENT_W, { size: 9 }) + 16
        + measure(f.completion, CONTENT_W, { size: 9 }) + 16
        + measure('Status: ' + f.status + '   |   Impact: ' + f.impact + '   |   Effort: ' + f.effort + '   |   External dependency: ' + f.external, CONTENT_W, { size: 8.3 }) + 6
      const h = titleH + bodyEstimate + 34
      ensure(h + (pendingHeading ? 44 : 0))
      flushPending()
      const top = doc.y
      // left accent bar
      font('Helvetica-Bold', 10.6, C.accent)
      doc.text(f.id, MARGIN.left, top, { lineBreak: false })
      const idW = doc.widthOfString(f.id) + 5
      font('Helvetica-Bold', 10.6, C.ink)
      doc.text(pdfSafe(f.title), MARGIN.left + idW, top, { width: titleW - idW })
      const tEnd = doc.y
      badgeObj.draw(PAGE.w - MARGIN.right - badgeObj.w, top - 1)
      doc.y = Math.max(tEnd, top + badgeObj.h) + 4

      // meta line
      font('Helvetica', 8.3, C.muted)
      const meta = 'Status: ' + f.status + '   |   Impact: ' + f.impact + '   |   Effort: ' + f.effort + '   |   External dependency: ' + f.external
      doc.text(pdfSafe(meta), MARGIN.left, doc.y, { width: CONTENT_W, lineGap: 1.2 })
      doc.y += 4

      const label = (t) => {
        ensure(26)
        font('Helvetica-Bold', 8.2, C.accent)
        doc.text(t.toUpperCase(), MARGIN.left, doc.y + 2, { lineBreak: false, characterSpacing: 0.6 })
        doc.y += 12
      }
      label('Evidence')
      bullets(f.evidence, 8.7)
      doc.y += 1
      label('What is missing')
      paragraph(f.missing, { size: 9, after: 2 })
      label('How to complete it')
      paragraph(f.completion, { size: 9, after: 6 })

      doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.w - MARGIN.right, doc.y).lineWidth(0.5).strokeColor(C.rule).stroke()
      doc.y += 12
    }

    /* ---------- 1. Executive summary ---------- */
    doc.y = MARGIN.top
    h1('1', 'Executive summary', 'exec')
    paragraph('The audit recorded ' + allFindings.length + ' findings: ' + allFindings.filter((f) => f.area === 'Admin').length + ' in the admin dashboard, ' + allFindings.filter((f) => f.area === 'User').length + ' in the user dashboard and ' + allFindings.filter((f) => f.area === 'Cross-cutting').length + ' cross-cutting. Every item below is proven by a file and line citation or is explicitly marked otherwise.', { after: 8 })
    paragraph('The dominant theme is that a large share of the application depends on database objects (24 tables and 15 RPCs) that are not present in supabase/migrations. supabase/migrations/docs/sql-order.md states that three migrations are intentionally not included. Everything financial, the spin wheel, referrals, messaging, ads settings, site content and admin security depends on those missing objects, and the rate limiter fails closed with HTTP 503 when its RPC is absent.', { after: 6 })
    paragraph('The second theme is user-visible placeholders or fabricated data: the Earn page shows demo offers, a referral count of 4, NGN 150 earned and a 4-of-7 streak; the header wallet balance is always zero because the status API omits the field; the Spin fraud view and outstanding metric are placeholders; Treasury and ads reporting have no revenue data; and Fixtures Sync / Bulk CSV are disabled. The third theme is missing operator screens for APIs that already exist (referrals settlement, rules, approval and campaign creation; spin event creation; bulk withdrawals; bank account management).', { after: 10 })

    paragraph('Totals by status', { font: 'Helvetica-Bold', size: 11, color: C.ink, after: 4 })
    table(['Status', 'Findings', 'Share'], [150, 90, 110], STATUSES.map((s) => [s, String(statusCounts[s]), (statusCounts[s] / allFindings.length * 100).toFixed(1) + '%']), { statusCol: 0, size: 8.6 })
    paragraph('Totals by impact', { font: 'Helvetica-Bold', size: 11, color: C.ink, after: 4 })
    table(['Impact', 'Findings'], [150, 90], IMPACTS.map((s) => [s, String(impactCounts[s])]), { size: 8.6 })

    paragraph('Top 10 launch blockers', { font: 'Helvetica-Bold', size: 11, color: C.ink, after: 4 })
    table(['#', 'Finding(s)', 'Blocker', 'Why it blocks launch'], [22, 56, 118, 307], topBlockers.map((b) => [String(b.rank), b.ids.join(', '), b.title, b.why]), { size: 8, boldCols: [2] })
    paragraph('Also in the High tier and worth scheduling early: A-30 (hardcoded third-party ad tags, CSP hosts and two ad service-worker files bypass admin controls and consent), A-03 (security-sensitive admin mutations are not written to the audit log), U-16 (bank withdrawal accepts an unverified account with name_match hardcoded true) and A-26 (Site settings Preview always returns 404).', { after: 8 })

    /* ---------- 2. Method ---------- */
    h1('2', 'Method and limits', 'method')
    bullets(methodNotes, 9)
    doc.y += 6

    /* ---------- 3-5 area sections ---------- */
    const renderArea = (number, title, data, keyPrefix) => {
      h1(number, title, keyPrefix === 'admin' ? 'admin' : keyPrefix === 'user' ? 'user' : 'cross')
      paragraph(keyPrefix === 'admin' ? 'One subsection per admin console area. Status words are always written out; colour is only a secondary cue.' : keyPrefix === 'user' ? 'One subsection per user-facing area. Status words are always written out; colour is only a secondary cue.' : 'Cross-cutting concerns that affect both dashboards.', { after: 8 })
      data.forEach((sec, i) => {
        h2(number + '.' + (i + 1), sec.name, keyPrefix + '/' + sec.name)
        for (const f of sec.findings) {
          const enriched = { ...f }
          findingCard(enriched)
        }
      })
    }
    renderArea('3', 'Admin dashboard', adminSections, 'admin')
    renderArea('4', 'User dashboard', userSections, 'user')
    renderArea('5', 'Cross-cutting concerns', crossSections, 'cross')

    /* ---------- 6. Phases ---------- */
    h1('6', 'Recommended build order', 'phases')
    paragraph('Phases are ordered by dependency: database first, then money integrity, then revenue features, then user-facing completeness, then governance and hardening.', { after: 8 })
    phases.forEach((ph, i) => {
      h2('6.' + (i + 1), ph.name, 'phase/' + i)
      paragraph(ph.goal, { font: 'Helvetica-Bold', size: 9.4, color: C.ink, after: 4 })
      bullets(ph.items, 8.9)
      paragraph('Dependencies: ' + ph.depends, { size: 8.8, color: C.muted, after: 8 })
    })

    /* ---------- 7. Complete ---------- */
    h1('7', 'Items checked and found complete', 'complete')
    paragraph('These features were reviewed and no incomplete marker was found in source. Complete is not a runtime guarantee; see section 9.', { after: 6 })
    bullets(completeItems, 9)
    paragraph('Complete findings by record: ' + allFindings.filter((f) => f.status === 'Complete').map((f) => f.id).join(', ') + '.', { size: 8.8, color: C.muted, after: 8 })

    /* ---------- 8. Questions ---------- */
    h1('8', 'Open questions for owner decisions', 'questions')
    let qi = 0
    for (const q of openQuestions) {
      qi += 1
      const indent = 18
      const h = measure(qi + '. ' + q, CONTENT_W - indent, { size: 9.2 }) + 5
      ensure(h)
      font('Helvetica-Bold', 9.2, C.accent)
      doc.text(String(qi) + '.', MARGIN.left, doc.y, { lineBreak: false })
      text(q, MARGIN.left + indent, doc.y, { size: 9.2, width: CONTENT_W - indent, lineGap: 1.5 })
      doc.y += 4
    }

    /* ---------- 9. Not verifiable ---------- */
    h1('9', 'Not verifiable from source', 'unverifiable')
    bullets(notVerifiable, 9)

    /* ---------- Closing note ---------- */
    ensure(40)
    doc.y += 8
    doc.moveTo(MARGIN.left, doc.y).lineTo(PAGE.w - MARGIN.right, doc.y).lineWidth(0.5).strokeColor(C.line).stroke()
    doc.y += 8
    paragraph('Generated by scripts/generate-incomplete-features-audit.mjs from commit ' + AUDIT.shortCommit + ' on ' + AUDIT.auditDate + '. Audit only; no application code was modified.', { size: 8.2, color: C.faint, after: 0 })

    doc.end()
  })
}

/* ------------------------------------------------------------------ */
/* Main                                                               */
/* ------------------------------------------------------------------ */

async function main() {
  fs.mkdirSync(OUT_DIR, { recursive: true })
  const mdPath = path.join(OUT_DIR, 'incomplete-features-audit.md')
  const pdfPath = path.join(OUT_DIR, 'incomplete-features-audit.pdf')

  const md = buildMarkdown()
  fs.writeFileSync(mdPath, md, 'utf8')

  // Pass 1 collects the page number for every heading key. The table of contents
  // has a fixed number of entries, so page breaks are identical in pass 2.
  const tocPages = {}
  const pass1 = await buildPdf(null, tocPages)
  const pass2 = await buildPdf(tocPages)
  fs.writeFileSync(pdfPath, pass2)

  console.log('[audit] findings:', allFindings.length, JSON.stringify(statusCounts))
  console.log('[audit] toc entries:', Object.keys(tocPages).length)
  console.log('[audit] wrote', path.relative(ROOT, mdPath), md.length, 'chars')
  console.log('[audit] wrote', path.relative(ROOT, pdfPath), pass2.length, 'bytes', '(pass1', pass1.length, 'bytes)')
}

main().catch((error) => {
  console.error('[audit] failed:', error)
  process.exitCode = 1
})
