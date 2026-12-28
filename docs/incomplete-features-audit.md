# FreeBetsNGN - Incomplete Features Audit

**Report type:** Read-only audit of incomplete, placeholder, mocked, broken or unimplemented features. No application code was changed.

| Field | Value |
| --- | --- |
| Repository | github.com/jamdz/freebetsNGN |
| Audited branch | main (default branch) |
| Audited commit | `1343b63e28c3374128e32ac6caa341aa0b4d3d87` |
| Commit date | 2026-12-27 15:45:32 UTC |
| Commit subject | Merge pull request #34 from jamdz/v0/separate-origin-ad-frame |
| Audit date | 2026-12-28 |
| Scope | Static source review of app/, components/, lib/, proxy.ts, supabase/, docs/, tests/, scripts/ and project config. No application code, configuration, tests, migrations or environment variables were modified. |

## 1. Executive summary

The audit recorded **73** findings: **36** in the admin dashboard, **27** in the user dashboard and **10** cross-cutting.

The single largest theme is that a large part of the application depends on database objects (24 tables and 15 RPCs) that are not present in `supabase/migrations`; `supabase/migrations/docs/sql-order.md` itself says three migrations are intentionally not included. Everything financial, the spin wheel, referrals, messaging, ads settings, site content and admin security depends on those missing objects. The second theme is that several high-visibility screens present placeholders or fabricated data (Earn, header wallet balance, Spin fraud/outstanding, Treasury, ads reporting, fixtures Sync/CSV). The third is missing operator UI for APIs that already exist (referrals settlement/rules/approval, spin event creation, bulk withdrawals, bank account management).

### Totals by status

| Status | Findings | Share |
| --- | ---: | ---: |
| Complete | 8 | 11.0% |
| Partial | 48 | 65.8% |
| Placeholder | 11 | 15.1% |
| Missing | 3 | 4.1% |
| Broken | 3 | 4.1% |
| Unverified | 0 | 0.0% |
| **Total** | **73** | **100%** |

### Totals by impact

| Impact | Findings |
| --- | ---: |
| Blocker | 13 |
| High | 21 |
| Medium | 29 |
| Low | 2 |
| None | 8 |

### Top 10 launch blockers

| # | Finding(s) | Blocker | Why it blocks launch |
| ---: | --- | --- | --- |
| 1 | C-01 | Missing database migrations | 24 tables and 15 RPCs used by code are not in supabase/migrations; a clean database cannot run money, spin, referrals, messaging, ads, site content, admin security or rate limits. |
| 2 | C-02 | Rate limiting fails closed | consume_rate_limit is missing, so every rate-limited route (admin login, auth, predictions, withdrawals, spin, OTP) returns 503. |
| 3 | A-18, A-19 | Automated payouts unavailable | Airtime and bank adapters are TODO stubs, "Send now via API" is disabled, and payout modes are hardcoded strings. |
| 4 | A-06, A-05 | No fixture ingestion | Football adapter returns mode "todo" in production and Sync/Bulk CSV are disabled, so fixtures enter by hand. |
| 5 | A-13, A-14 | Spin the Wheel cannot launch | No admin UI to create an event (POST exists) and spin tables/RPCs are absent from migrations. |
| 6 | A-15, A-16 | Referral operations incomplete | Settlement, rule editing, approve/reject, campaign creation and export have APIs but no UI, on top of missing referral schema. |
| 7 | U-17, A-22 | Wallet and withdrawal core missing from repo | wallet_summary, is_user_qualified, create_withdrawal, admin_update_withdrawal and related tables are not versioned. |
| 8 | U-26 | Wallet balance always shows zero | /api/auth/status returns no balance field while the header reads user.rewardBalanceNaira. |
| 9 | U-18 | Earn page shows fabricated account data | Demo offers, referral count 4, total earned NGN 150 and a 4-of-7 streak are hardcoded. |
| 10 | U-06 | Mock OTP auto-enabled outside production | Any non-production environment accepts fixed code 123456 and returns it; ALLOW_MOCK_OTP is documented but unread. |

Also in the High tier and worth scheduling early: A-30 (hardcoded third-party ad tags, CSP hosts and two ad service-worker files bypass admin controls and consent), A-03 (security-sensitive admin mutations are not written to the audit log), U-16 (bank withdrawal accepts an unverified account with `name_match` hardcoded true) and A-26 (Site settings Preview always 404s).

## 2. Method and limits

- Audited branch: main (default branch). Audited commit: 1343b63e28c3374128e32ac6caa341aa0b4d3d87 (2026-12-27 15:45:32 UTC, "Merge pull request #34 from jamdz/v0/separate-origin-ad-frame").
- Evidence was collected by reading source files and running read-only searches across app/, components/, lib/, proxy.ts, supabase/, docs/, tests/, scripts/, package.json, vercel.json, next.config.mjs and .env.example.
- Database cross-check: every .from('table') and .rpc('name') call in app/, components/ and lib/ was compared against CREATE TABLE and CREATE FUNCTION statements in supabase/migrations/*.sql.
- The existing test suite was executed with pnpm test on the audited commit: 26 tests passed, 0 failed.
- Status meanings: Complete = no incomplete marker found in source; Partial = implemented with confirmed gaps or missing schema; Placeholder = visible placeholder, mock, TODO or hardcoded fake value; Missing = no implementation found; Broken = implemented but provably non-functional or mismatched; Unverified = could not be determined from source.
- Impact: Blocker = prevents launch or a core money flow; High = major feature unusable or misleading; Medium = limited functionality or notable risk; Low = cosmetic or cleanup. Effort: S = small, M = medium, L = large. Effort is a relative size, not a time estimate.
- Evidence citations are file:line as written in the audited commit. Many files are authored as very few long lines, so a single line number may cover a whole component.
- Limits: no application runtime, database, provider account or Vercel environment was accessed. "Complete" means no incomplete marker was found in code, not that the feature was observed working.

## 3. Admin dashboard

### 3.1 Overview

#### A-01 - Pending withdrawals card is hardcoded to "Not available"

**Status:** Placeholder | **Impact:** High | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/overview-panel.tsx:14 - the card list literally ends with ['Pending withdrawals', 'Not available'].
- app/api/admin/overview/route.ts:17-26 - the six metric queries and JSON payload contain no withdrawal metric at all.

**What is missing:** There is no pending-withdrawals metric in the overview API, and the UI card is a fixed string rather than a data binding.

**How to complete it:** Add a withdrawals count/sum query (status in pending/approved/processing) to the overview route, return pending_withdrawals, register it in the errors map, and bind the card to the value.

#### A-02 - Failed overview metrics render as "Not available" with no partial-data warning

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/overview/route.ts:11-15, 26 - metric failures are collected in an errors object and each value becomes null.
- components/admin/overview-panel.tsx:8 - display() converts null/undefined to the words "Not available"; the errors object is never rendered.

**What is missing:** Operators cannot tell a genuine zero from a failed query, and there is no banner naming which metrics failed.

**How to complete it:** Render data.errors as a warning banner listing failed metric names, and label the affected cards as partial data.

### 3.2 Audit log

#### A-03 - Security-sensitive admin mutations write no audit rows

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/admin/security/admins/route.ts:27, 41 - POST (create admin) and PATCH (activate, reset password) contain no writeAudit call anywhere in the file.
- app/api/admin/security/sessions/route.ts:30, sessions/[id]/revoke/route.ts:8, sessions/revoke-others (POST), totp/setup/route.ts:10, totp/confirm/route.ts:10 - no writeAudit call in any of these files.
- components/admin/admin-console.tsx:31 - the client audit callback passed to panels is previewAudit = () => undefined.

**What is missing:** Creating admins, resetting admin passwords, activating/deactivating admins, revoking sessions and enabling TOTP leave no trace in audit_log.

**How to complete it:** Call writeAudit in every security mutation route with actor, target admin id and redacted details; add tests asserting an audit row per action.

#### A-04 - Client audit callbacks are no-ops and lib/admin-audit.ts is an unused in-memory store

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/admin-console.tsx:31-32 - previewAudit = () => undefined is passed as the audit prop to Spin, Referrals, Withdrawals, API Configuration, Site settings, Ads and Offers and Email and SMS panels.
- lib/admin-audit.ts:2-4 - an in-memory entries array with recordAdminAudit/getAdminAudit; no file imports this module.
- Server routes generally do call writeAudit (lib/admin-api.ts), so server-side audit is the real path.

**What is missing:** The audit prop is decorative; client-side audit calls silently do nothing, which hides the server-side gaps such as A-03.

**How to complete it:** Remove the audit prop and the dead module, or replace it with server-recorded actions; document that audit_log is written only by route handlers.

### 3.3 Fixtures

#### A-05 - Sync and Bulk CSV controls are disabled placeholders

**Status:** Placeholder | **Impact:** High | **Effort:** L | **External dependency:** Football data provider API key and contract

**Evidence**
- components/admin/fixtures-panel.tsx:38 - two disabled buttons labelled "Sync - Coming soon" and "Bulk CSV - Coming soon".

**What is missing:** No fixture synchronisation and no CSV import/export exists; fixture capture is manual and one-by-one.

**How to complete it:** Implement the sync endpoint using the football adapter plus a validated CSV upload/export, then wire the buttons with busy and error states.

#### A-06 - Football provider adapter is a stub (mock in non-production, "todo" in production)

**Status:** Placeholder | **Impact:** Blocker | **Effort:** L | **External dependency:** Football data provider API key and contract

**Evidence**
- lib/providers/football.ts:3 - returns mode "mock" with a preview fixture when NODE_ENV is not production, then returns { mode: 'todo' } with a TODO comment for endpoint, auth header, mapping and usage headers.
- app/api/admin/integrations/[key]/route.ts:13 - "Test connection" calls syncFixtures, so it exercises the stub.

**What is missing:** The entire production code path for automated fixture ingestion is unimplemented.

**How to complete it:** Choose a provider, implement request/mapping/usage parsing, persist fixtures with conflict rules, and add adapter tests with recorded provider responses.

#### A-07 - No create-fixture UI even though POST /api/admin/fixtures exists

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/fixtures/route.ts:22 - POST create handler with createSchema (line 6).
- components/admin/fixtures-panel.tsx:38 - rendered actions are Edit, Postpone and Void only; no create form or button is rendered.

**What is missing:** Admins cannot add a fixture from the console, so the existing POST route has no caller.

**How to complete it:** Add a create dialog using the catalog (competition, home team, away team) and kickoff time, posting to the existing route.

#### A-08 - No admin path to create gameweeks or manage competitions and teams

**Status:** Missing | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/admin/gameweeks/route.ts:4 - GET only; there is no POST to create a gameweek.
- app/api/admin/gameweeks/[id]/route.ts:4 - PATCH only, and it only toggles qualification_waived.
- app/api/admin/catalog/route.ts:4 - GET only for competitions and teams.
- supabase/seed.sql - gameweek, competitions and teams are created by seed SQL, not by the console.

**What is missing:** Weekly operations (new gameweek, new competitions or promoted teams) require manual SQL.

**How to complete it:** Add a gameweek creation endpoint (or scheduled generator) and CRUD for competitions and teams, with admin UI and audit logging.

### 3.4 Settlement

#### A-09 - Settlement preview and score entry are implemented in code

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** None (runtime verification pending)

**Evidence**
- components/admin/settlement-panel.tsx:26 - posts scores to /api/admin/fixtures/{id}/settle with client-side 0-30 validation and a dry-run preview.
- app/api/admin/fixtures/[id]/settle/route.ts:4 - POST handler calling settle_fixture_admin (defined in supabase/migrations/20261020000000_core_backend.sql).
- app/api/admin/settlement/route.ts calls admin_fixture_prediction_stats, also defined in the core migration.

**What is missing:** No incomplete marker found in source review. Runtime behaviour of the RPCs was not executed.

**How to complete it:** Not required in code; add an integration test that settles a seeded fixture and asserts prediction points and ledger entries.

### 3.5 Prizes

#### A-10 - Prizes panel works but its standings query depends on weekly_leaderboard, which is not in the repo migrations

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/prizes-panel.tsx:48-51 - refresh qualification, preview payout and run payout are wired.
- app/api/admin/prizes/standings/route.ts:4 - queries weekly_leaderboard; that view is not defined in supabase/migrations (see C-01).

**What is missing:** The database view the standings screen reads from only exists outside the repository.

**How to complete it:** Restore the missing migration that defines weekly_leaderboard, then add a CI check that every table/view referenced in code exists after migrations run.

### 3.6 Spin the Wheel

#### A-11 - Fraud view is not connected

**Status:** Placeholder | **Impact:** Medium | **Effort:** M | **External dependency:** None

**Evidence**
- components/admin/spin-panel.tsx:10 - clicking "Fraud view" renders "Not connected yet: device data is not available."
- supabase/migrations/20261020000000_core_backend.sql:149, 157 - devices and fraud_flags tables exist, but no spin admin route reads them.

**What is missing:** No device or IP signal is captured per spin and no fraud list is surfaced.

**How to complete it:** Record device fingerprint and IP on spin POST, store flags, and render an event-scoped fraud table from devices/fraud_flags.

#### A-12 - outstanding_to_settle is hardcoded to 0

**Status:** Placeholder | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/spin/events/[id]/route.ts:2 - monitor object returns outstanding_to_settle: 0 literally.
- components/admin/spin-panel.tsx:10 - the Outstanding metric renders monitor?.outstanding_to_settle ?? 0.

**What is missing:** The operator monitor always reports zero outstanding spin winnings regardless of data.

**How to complete it:** Compute pending spin credits from wallet_ledger (type spin, status pending or unpaid) for the event and return the real sum; add a unit test.

#### A-13 - No UI to create a spin event although POST /api/admin/spin/events exists

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/admin/spin/events/route.ts:6 - POST validates the full event schema and inserts a draft spin_events row.
- components/admin/spin-panel.tsx:10 - only lists events, PATCHes actions, and links the winners export; no create or edit form is rendered.

**What is missing:** Admins cannot create a spin event from the console, so the feature cannot be launched without calling the API directly.

**How to complete it:** Add a create/edit form for name, window, spins per user, eligibility, winners target, three fixed prizes, random range, win chance, cap and notify flag.

#### A-14 - Spin depends on spin_events, spin_results, spin_user and spin_tick, none of which are in the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/spin/route.ts:13-24 - reads spin_events/spin_results and calls rpc spin_user.
- app/api/cron/wallet-release/route.ts:23 - calls rpc spin_tick on every cron run.
- Neither table nor either RPC is defined in supabase/migrations (see C-01).

**What is missing:** Table definitions, the spin RNG/eligibility logic and the settlement tick all live outside the repository.

**How to complete it:** Restore the migration and verify per-user limits, prize cap enforcement and winner selection with SQL tests.

### 3.7 Referrals

#### A-15 - Referrals admin has no UI for settlement, rule editing, approve/reject, campaign creation or log export

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- components/admin/referrals-panel.tsx:10 - only calls overview, logs, campaigns (GET), program PATCH (lock/reopen) and campaign PATCH (activate/end).
- Unreferenced APIs: app/api/admin/referrals/settle/route.ts:4, rules/route.ts:6, [id]/route.ts:4, campaigns/route.ts:7 (POST) and logs/export/route.ts:2 have no caller in app/ or components/.

**What is missing:** Five operator workflows exist only as API routes: settling general referrals, editing rules, approving/rejecting individual referrals, creating campaigns and exporting logs.

**How to complete it:** Add referrals screen sections or tabs that call these routes, including the AdminPasswordDialog confirmation already used for campaign activate/end.

#### A-16 - Referral admin APIs depend on tables and RPCs absent from the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/admin/referrals/overview/route.ts reads referral_program_state, referrals and referral_settlements.
- app/api/admin/referrals/campaigns/route.ts:7 writes promo_campaigns; settle route calls settle_general_referrals; program route calls admin_referral_program; [id] route calls admin_set_referral; campaigns/[id] calls end_promo_campaign.
- None of these objects are defined in supabase/migrations (see C-01).

**What is missing:** Referral program storage and state transitions live only in the live database.

**How to complete it:** Restore the migration and add SQL tests for referral qualification, crediting and settlement.

#### A-17 - Promotional campaign attribution is not implemented

**Status:** Partial | **Impact:** Medium | **Effort:** M | **External dependency:** None

**Evidence**
- components/auth-provider.tsx:41 - signUp sends campaignCode in user metadata.
- supabase/migrations/20261020000000_core_backend.sql:288-309 - handle_new_user reads only referralCode and always sets referred_program to general; campaignCode is ignored.
- supabase/migrations/20261020000000_core_backend.sql:34 - profiles.promo_campaign_id exists but no code in the repo writes it.

**What is missing:** Users arriving with a campaign code are attributed to the general program only, so promo campaigns cannot track signups in the repository schema.

**How to complete it:** Resolve campaignCode during signup (trigger or route), set promo_campaign_id, insert the promo referral row and test attribution end to end.

### 3.8 Withdrawals

#### A-18 - "Send now via API" is unavailable and payout modes are hardcoded strings

**Status:** Placeholder | **Impact:** Blocker | **Effort:** L | **External dependency:** Airtime VTU and bank transfer provider accounts and contracts

**Evidence**
- components/admin/withdrawals-panel.tsx:9 - renders "Payout mode: ... Send now via API: Coming with the API configuration update".
- app/api/admin/withdrawals/route.ts:52 - payout_modes is hardcoded to { airtime: "Coming with the API configuration update", bank: "manual" }.
- app/api/admin/withdrawals/[id]/action/route.ts:7 - the action schema already accepts send_api and pay_api and calls sendAirtime/sendTransfer, but the panel only sends approve, reject and mark_sent.

**What is missing:** There is no operator control to trigger provider payouts and no payout mode derived from integration settings.

**How to complete it:** After the adapters exist, expose send_api/pay_api with the password dialog, derive payout_modes from integration isActive/mode, and add failure hold/retry states.

#### A-19 - Airtime and bank provider adapters are stubs with TODO production code

**Status:** Placeholder | **Impact:** Blocker | **Effort:** L | **External dependency:** VTU.ng credentials; Paystack/Flutterwave/Monnify keys and transfer approvals

**Evidence**
- lib/providers/airtime.ts:3-4 - getBalance returns mode "todo" in production; sendAirtime returns mocked success when NODE_ENV is not production and has TODO production code.
- lib/providers/bank.ts:3-4 - verifyAccount returns a development test account outside production; sendTransfer is mocked outside production and has TODO production code.

**What is missing:** No real airtime disbursement, no bank account verification and no bank transfer call exists.

**How to complete it:** Implement both adapters with idempotency keys, timeouts and integration_logs writes; verify the /api/webhooks/bank callback; run sandbox payout tests.

#### A-20 - No admin UI for bulk approve or withdrawal rules settings

**Status:** Missing | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/withdrawals/bulk/route.ts:3 - POST bulk approve (up to 50 ids, approve only) has no caller in components/.
- app/api/admin/withdrawals/settings/route.ts:8, 16 - GET/PATCH of 11 withdrawal rule keys has no caller in components/.

**What is missing:** Batch approval and withdrawal limits, fees, cooldowns and pause switches can only be changed through direct API calls.

**How to complete it:** Add row selection with a bulk approve action and a withdrawal rules form to the Withdrawals screen; both routes also need writeAudit.

#### A-21 - Admin password and destructive confirmations use window.prompt / window.confirm

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/withdrawals-panel.tsx:9 - window.prompt for rejection reason, provider reference and admin password.
- components/admin/users-panel.tsx:24 - window.prompt for the admin password on reactivation.
- components/admin/security-panel.tsx:78-79 - window.prompt for a new admin password and window.confirm for status and session actions.
- components/admin/spin-panel.tsx:10 - window.prompt to type END before ending an event.
- components/admin/admin-password-dialog.tsx exists and is used by Settings and Referrals, showing the intended pattern.

**What is missing:** Password entry is unmasked in a browser prompt with no validation feedback and inconsistent UX across panels.

**How to complete it:** Replace prompts with AdminPasswordDialog plus inline fields for reason/reference; keep server-side password verification as the authority.

#### A-22 - Withdrawal admin actions depend on the missing admin_update_withdrawal RPC and withdrawals table

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/withdrawals/[id]/action/route.ts:8 - reads withdrawals, then calls rpc admin_update_withdrawal.
- app/api/admin/withdrawals/bulk/route.ts:3 - also calls admin_update_withdrawal.
- Neither the table nor the RPC is defined in supabase/migrations (see C-01).

**What is missing:** The money-state machine for withdrawals is only in the live database.

**How to complete it:** Restore the migration and add tests for status transitions, balance holds and ledger consistency.

### 3.9 API Configuration

#### A-23 - Integration configuration saves for three providers, but test connections hit stubs and logs are shown for airtime only

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** Provider credentials

**Evidence**
- app/api/admin/integrations/[key]/route.ts:9 - schemas exist only for football, airtime and bank_transfer; :12-13 handle PUT and POST test.
- components/admin/api-configuration-panel.tsx:11 - the recent-calls list is pinned to /api/admin/integrations/airtime/logs.
- Email and SMS are configured in the separate Email and SMS panel, not here.

**What is missing:** Test connection currently reports stub behaviour (A-06, A-19) and other providers have no visible call history on this screen.

**How to complete it:** Show per-key logs (the logs route is generic) and pass real test results once the adapters are implemented.

### 3.10 Treasury

#### A-24 - Treasury shows only weekly budget and paused flag; revenue tracking is not connected

**Status:** Placeholder | **Impact:** High | **Effort:** L | **External dependency:** Ad network and offerwall revenue data or a manual finance workflow

**Evidence**
- components/admin/treasury-panel.tsx:8-9 - fetches /api/admin/settings and renders just weekly_budget_naira and prizes_paused.
- app/api/admin/settings/route.ts:13 - the selected columns contain no revenue or payout fields.
- components/admin/ads-offers-panel.tsx:135 - "Revenue tracking arrives with the treasury update."

**What is missing:** No revenue, payout outflow, offer cost, ad income or net margin data exists in the console.

**How to complete it:** Define a revenue/outflow model (ad income entries, prize payouts, withdrawal outflows, offer and spin payouts), add read endpoints and build the treasury view with date filters.

### 3.11 Users

#### A-25 - Users panel is wired but depends on the user_balances view missing from the repo migrations

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/users-panel.tsx:20-29 - search, status filter, suspend/ban/reactivate and credit adjustments call /api/admin/users and /api/admin/users/{id}.
- app/api/admin/users/route.ts:4 - list query reads user_balances, which is not defined in supabase/migrations (see C-01).

**What is missing:** The balances view that backs the user list only exists outside the repository.

**How to complete it:** Restore the view migration and add a test that the list endpoint returns balances for a seeded user.

### 3.12 Site settings

#### A-26 - Preview button opens a URL that always returns 404

**Status:** Broken | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/site-settings-panel.tsx:9 - Preview runs window.open('/admin/site-preview').
- proxy.ts:53 - /admin and /admin/* always return 404.
- proxy.ts:54-58 - ADMIN_PATH rewrites to /console-internal/{path}, but the preview page lives at app/admin/site-preview/page.tsx, not app/console-internal/site-preview.

**What is missing:** Draft preview is unreachable at any configured path, and the button also does not save pending draft changes first.

**How to complete it:** Move the preview page under app/console-internal/site-preview, open ${ADMIN_PATH}/site-preview, and save or pass the draft before rendering.

#### A-27 - Site settings, SEO and legal editor depend on tables missing from the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/site/settings/route.ts:7-8 - reads and writes site_settings.
- app/api/admin/site/seo/route.ts writes seo_pages; app/api/admin/site/legal/[slug]/route.ts writes legal_pages and legal_versions.
- None of these tables are defined in supabase/migrations (see C-01).

**What is missing:** Site content management only works against the live database.

**How to complete it:** Restore the admin config tables migration and seed the legal pages and site settings defaults.

### 3.13 Ads and Offers

#### A-28 - Reporting tab is a placeholder

**Status:** Placeholder | **Impact:** Medium | **Effort:** M | **External dependency:** Ad network revenue reporting or manual entries

**Evidence**
- components/admin/ads-offers-panel.tsx:135 - the reporting tab renders only the sentence "Revenue tracking arrives with the treasury update."

**What is missing:** There is no ad revenue entry, report or reconciliation screen.

**How to complete it:** Implement the shared revenue ledger and reporting view (same backend as A-24), including offerwall payout totals.

#### A-29 - AdGem reversal / chargeback handling is a TODO

**Status:** Partial | **Impact:** Medium | **Effort:** M | **External dependency:** AdGem documentation or contract confirming reversal events

**Evidence**
- app/api/postbacks/[provider]/route.ts:76-77 - comment states AdGem v2/v3 postbacks define no reversal signal, followed by "TODO: Add reverse_offer handling if AdGem documents a supported reversal event."

**What is missing:** A reversed offer cannot be clawed back automatically.

**How to complete it:** When AdGem documents a reversal event, add a handler that reverses the ledger entry; until then add a manual admin adjustment playbook.

#### A-30 - Hardcoded third-party ad tags, CSP hosts and two ad service-worker files bypass admin ad controls and consent

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** Confirmation of which ad networks are contractually active

**Evidence**
- app/layout.tsx:14 - a hardcoded <meta name="monetag"> and a quge5.com script tag are injected on every page in the root layout.
- lib/csp.mjs:23-25 - hardcoded ad script hosts (quge5.com, boroka.org, b3mny.com, auqot.com, ekhay.com), image host static.nresystems.com and connect hosts 6opo.com and usrpubtrck.com.
- public/5gvci-ad-service-worker.js:1-5 and ./sw-NVyQY.js in the repo root - ad service worker stubs that import https://5gvci.com/act/files/service-worker.min.js.
- components/ads/AdManager.tsx:85, 102 - consent gating exists only for scripts rendered by AdManager, not for the root-layout tags.

**What is missing:** These scripts are outside ad_networks/ad_placements, are not gated by the consent banner, and cannot be changed from the console; tests/ad-frame-security.test.mjs:53 asserts static.nresystems.com is absent from the ad-frame route while lib/csp.mjs still allowlists it.

**How to complete it:** Remove hardcoded tags and hosts, migrate any retained network to the admin-managed snippet with AD_SCRIPT_HOSTS and consent gating, delete the rogue service workers, and update the CSP test.

#### A-31 - Ads settings depend on ad_networks and ad_placements, which are not in the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- lib/server/ads.ts:39-40 - reads ad_networks and ad_placements.
- app/api/admin/ads/networks/route.ts:48 - GET reads ad_networks; placements route reads ad_placements.
- Neither table is defined in supabase/migrations (see C-01).

**What is missing:** The ads module cannot load or save its configuration from a clean database.

**How to complete it:** Restore the admin config tables migration with defaults matching lib/server/ads.ts.

### 3.14 Email and SMS

#### A-32 - Messaging panel is fully wired but depends on tables missing from the repo migrations

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** SMTP and SMS provider credentials

**Evidence**
- components/admin/communications-panel.tsx - tabs for providers, templates and delivery logs calling all /api/admin/messaging/* routes.
- lib/notifications.ts:49-50 - inserts into notification_outbox; lib/providers/email.ts:41-43 writes delivery_logs; templates route uses message_templates.
- notification_outbox, message_templates, delivery_logs and integration_settings are not defined in supabase/migrations (see C-01).

**What is missing:** Email delivery, templates and delivery history cannot work against a database built from this repository.

**How to complete it:** Restore the migration that creates notification_outbox, message_templates, delivery_logs and integration_settings.

#### A-33 - Notifications are email-only; SMS is used solely for OTP despite the "Email and SMS" label

**Status:** Partial | **Impact:** Medium | **Effort:** M | **External dependency:** SMS provider sender ID and pricing

**Evidence**
- lib/notifications.ts:7-8 - ten outbox events (withdrawals, account status, spin win, prize won, referral credit).
- lib/notifications.ts:50 - every outbox row is inserted with channel: 'email'.
- lib/providers/sms.ts:33 sendVerificationSms is referenced only by app/api/verification/phone/route.ts:6.

**What is missing:** No SMS notification channel exists for outbox events even though the admin panel is named Email and SMS.

**How to complete it:** Add per-event channel selection and an SMS sender for outbox rows with the same caps and logging, or relabel the console area to clarify SMS is verification-only.

### 3.15 Settings

#### A-34 - Withdrawal rules and general referral rules cannot be edited from Settings

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/settings-panel.tsx:16-21 - form covers points, boosters, streak, prize tiers, minimum predictions, qualification rules, weekly budget and prizes_paused.
- app/api/admin/settings/route.ts:4-12 - PUT schema excludes withdrawal_rules and general_referral_rules even though :13 selects them.
- Dedicated rules APIs exist for referrals (rules/route.ts:6) and withdrawals (withdrawals/settings/route.ts:16) but have no UI.

**What is missing:** Changing withdrawal limits, fees, cooldowns or general referral rules requires calling APIs directly.

**How to complete it:** Add validated sections for both rule sets to Settings (with password confirmation), or link to the new Referrals and Withdrawals rule screens.

### 3.16 Security

#### A-35 - Security panel depends on admin_users and admin_sessions tables missing from the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- components/admin/security-panel.tsx:78-79 - administrator list, session revoke and TOTP setup/confirm are wired.
- app/api/admin/security/admins/route.ts:27, 41 and sessions/route.ts:30 read admin_users and admin_sessions.
- lib/admin-auth.ts reads and writes admin_sessions and admin_users; neither table is defined in supabase/migrations (see C-01).

**What is missing:** Admin accounts, sessions and TOTP secrets have no schema in the repository.

**How to complete it:** Restore the migration, verify the totp_secret_ciphertext column exists, and add a test that admin login and session revocation work on a migrated database.

### 3.17 Admin shell and access

#### A-36 - Admin console is reachable only when ADMIN_PATH is set; /admin and /console-internal always 404

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- proxy.ts:51-58 - if ADMIN_PATH is unset, adminPath is null and no rewrite happens; /admin, /admin/*, /console-internal and /console-internal/* always return 404.
- app/console-internal/page.tsx:5-7 - renders AdminConsole only through the rewrite.

**What is missing:** A deployment without ADMIN_PATH has no reachable admin console, and the preview link hardcodes /admin (A-26).

**How to complete it:** Document ADMIN_PATH as required, add a startup/build-time warning when it is missing, and derive all admin console links from it.

## 4. User dashboard

### 4.1 Landing

#### U-01 - Landing page renders published site settings and public prize rules

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** None (runtime verification pending)

**Evidence**
- app/page.tsx:6-7 - loads settings, SEO row and public rules, then renders LandingPage.
- components/landing-page.tsx:8 - renders weekly prize tiers from rules.prizeTiers.

**What is missing:** No incomplete marker found in source review.

**How to complete it:** Not required in code; verify rendered copy against published legal and prize content.

### 4.2 Signup

#### U-02 - Signup email redirect falls back to a development environment variable

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/auth-provider.tsx:41 - emailRedirectTo uses NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL ?? `${window.location.origin}/auth/callback`.
- .env.example:16 - only NEXT_PUBLIC_DEV_SUPABASE_REDIRECT_URL is documented; NEXT_PUBLIC_SITE_URL is used in app/layout.tsx:12 but missing from .env.example.

**What is missing:** A production build that still has the development redirect variable set sends confirmation links to the wrong host, and there is no canonical site URL in the callback path.

**How to complete it:** Build the redirect from NEXT_PUBLIC_SITE_URL in production, restrict the dev variable to non-production, and document both.

#### U-03 - Signup form and Supabase signUp are wired with profile metadata

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** Supabase Auth project configuration

**Evidence**
- components/auth-forms.tsx:20 - zod-validated form with email, nickname, Nigerian phone (+234), password, referral code, 18+ and terms checkboxes.
- components/auth-provider.tsx:41 - signUp passes nickname, phone, referralCode and campaignCode metadata and routes to /verify.
- supabase/migrations/20261020000000_core_backend.sql:288 - handle_new_user creates the profile row from metadata.

**What is missing:** No incomplete marker in code; campaign attribution itself is incomplete (A-17).

**How to complete it:** Not required in code beyond A-17; verify email delivery and profile trigger in a staging project.

### 4.3 Login

#### U-04 - Login works, but resolve-identifier discloses account existence, email and status to unauthenticated callers

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/auth/resolve-identifier/route.ts:16-23 - accepts email, phone or nickname and returns { email, status, deactivatedAt }.
- components/auth-provider.tsx:42 - calls this endpoint before signInWithPassword and separately rejects banned/suspended accounts.
- proxy.ts:21 - the route is covered by the auth rate-limit policy, which itself depends on the missing consume_rate_limit RPC (C-02).

**What is missing:** Anyone can map a nickname, phone or email to an account email and status; the lookup is also a separate request from the password check.

**How to complete it:** Perform identifier resolution inside the sign-in flow, return a single generic error for unknown/banned/suspended accounts, and never return the email or status.

### 4.4 Email verification

#### U-05 - Email verification page and resend flow are wired to Supabase Auth

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** Supabase Auth SMTP configuration

**Evidence**
- app/verify/page.tsx:1 and app/verify/email/page.tsx:17-21 - resend uses supabase.auth.resend({ type: signup }).
- components/auth-forms.tsx:22 - VerifyForm handles email step and calls auth.resend.

**What is missing:** No incomplete marker in code; actual email delivery depends on Supabase project SMTP settings outside the repo.

**How to complete it:** Not required in code; confirm SMTP and redirect allow-list in Supabase.

### 4.5 Phone verification

#### U-06 - Non-production always uses a fixed mock OTP (123456) and returns it in the API response; ALLOW_MOCK_OTP is never read

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** SMS provider credentials

**Evidence**
- app/api/verification/phone/route.ts:9 - MOCK_OTP_ENABLED = process.env.NODE_ENV !== 'production'.
- app/api/verification/phone/route.ts:28, 56 - mock bypasses SMS integration checks and sets code to '123456'.
- app/api/verification/phone/route.ts:75 - response includes developmentCode whenever mock is true.
- .env.example:26-27 - documents ALLOW_MOCK_OTP with a warning, but no source file reads that variable.

**What is missing:** Any preview or staging deployment running with NODE_ENV other than production accepts and prints a fixed OTP, and operators relying on .env.example will believe opt-in is required.

**How to complete it:** Gate mock OTP on ALLOW_MOCK_OTP === 'true' AND NODE_ENV !== 'production'; never return the code unless explicitly enabled; log a boot warning; update .env.example.

#### U-07 - Phone verification depends on the phone_otps table, which is not in the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/verification/phone/route.ts:45 - cooldown and daily cap queries read phone_otps.
- app/api/auth/verify-phone/route.ts:23 - verify queries phone_otps and hashes codes with OTP_HASH_SECRET.
- phone_otps is not defined in supabase/migrations (see C-01).

**What is missing:** OTP issuance, cooldown, attempt limits and consumption have no schema in the repository.

**How to complete it:** Restore the phone_otps migration and add tests for expiry, attempt lockout and single-use codes.

### 4.6 Forgot and reset password

#### U-08 - Forgot and reset password forms are implemented with Supabase Auth

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** Supabase Auth SMTP configuration

**Evidence**
- components/auth-forms.tsx:23-39 - resetPasswordForEmail with redirectTo /auth/callback?next=/reset-password.
- components/auth-forms.tsx:56-82 - updateUser({ password }) after the recovery session is established.
- app/forgot-password/page.tsx:1-2 and app/reset-password/page.tsx:1-5 mount the forms.

**What is missing:** No incomplete marker in code; runtime depends on Supabase Auth redirect allow-list and email delivery.

**How to complete it:** Not required in code; verify the callback exchange on staging.

### 4.7 Home

#### U-09 - Qualification tracker always renders 7 days, hardcodes fixtures to 0 and ignores minFixturesForDayToCount

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/qualification-tracker.tsx:19 - Array.from({ length: 7 }) regardless of configured window.
- components/freebet/qualification-tracker.tsx:25 - returned Day objects always set fixtures: 0.
- supabase/migrations/20261020000000_core_backend.sql:210 - defaults are minActiveDays 6, minPredictionsPerActiveDay 4, minFixturesForDayToCount 4.

**What is missing:** The tracker can show "done" days that the qualification RPC would reject for insufficient fixtures, and it cannot represent rules needing more than 7 days.

**How to complete it:** Derive the day strip from the active window and rule values, load per-day fixture counts from daily_activity/fixtures, and reflect the fixture threshold in each day state.

#### U-10 - Greeting is always "Good morning"

**Status:** Partial | **Impact:** Low | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/prediction-workspace.tsx:32 - hardcoded "Good morning, {nickname}".

**What is missing:** Time-of-day greeting is static.

**How to complete it:** Compute the greeting in Africa/Lagos time or remove it.

### 4.8 Fixtures

#### U-11 - Fixtures browser with day/competition filters and prediction sheet is implemented

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/prediction-workspace.tsx:33 - FixturesBrowser loads /api/read-model?resource=fixtures, filters by day and competition, opens PredictionSheet.
- app/fixtures/page.tsx:16-19 - mounts FixturesBrowser.

**What is missing:** No incomplete marker in code; runtime depends on fixture data and read-model RPCs/views.

**How to complete it:** Not required in code; verify with seeded fixtures.

### 4.9 Predictions

#### U-12 - Predictions history page (pending/settled tabs and summary) is implemented

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/real-predictions-page.tsx:18-25 - loads /api/read-model?resource=predictions and renders pending/settled tabs with points, exact and correct counts.
- app/predictions/page.tsx:1 - mounts RealPredictionsPage.

**What is missing:** No incomplete marker in code; points depend on settlement (A-09).

**How to complete it:** Not required in code; verify after a settled fixture.

### 4.10 Leaderboard

#### U-13 - Prize ranks are computed but never used in the leaderboard UI

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/real-leaderboard-page.tsx:15 - const prizeRanks = new Set(...(data.prizeTiers)) is never referenced afterwards.
- components/freebet/real-leaderboard-page.tsx:16 - rows render rank, points, exact scores and correct results only; no prize amount or prize-position cue.
- app/api/read-model/route.ts:75, 92, 113 - the API does return prizeTiers.

**What is missing:** Users cannot see which ranks win prizes or how much, even though the data is loaded.

**How to complete it:** Show the prize amount for rows whose rank is in prizeRanks and add a tier legend; remove the unused set.

#### U-14 - Leaderboard reads the weekly_leaderboard view, which is missing from the repo migrations

**Status:** Partial | **Impact:** High | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/read-model/route.ts:49 - supabase.from('weekly_leaderboard').select(...).
- weekly_leaderboard is not defined in supabase/migrations (see C-01).

**What is missing:** The leaderboard query has no schema in the repository.

**How to complete it:** Restore the view migration and test weekly, monthly and all-time aggregation.

### 4.11 Rewards

#### U-15 - Rewards history ignores API pagination and filters only the first page client-side

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/rewards-workspace.tsx:12 - useSWR('/api/rewards') without page parameters; filter is applied to the returned rows in the browser.
- app/api/rewards/route.ts:8-13 - returns page_size 10 by default with buildPagination for both history and withdrawals.

**What is missing:** Users with more than 10 ledger rows or withdrawals cannot see older records, and the type filter hides rather than queries.

**How to complete it:** Add page controls per table and pass page, page_size and type to /api/rewards (the API already supports them).

#### U-16 - No bank-account management, and the bank withdrawal form accepts a typed account with name_match hardcoded to true

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** Bank account verification provider

**Evidence**
- components/freebet/withdrawal-center.tsx:10 - bank name, account number and account name are free-text inputs and the request body hardcodes name_match: true.
- app/api/bank-account/route.ts and app/api/bank-account/verify/route.ts exist but are not referenced anywhere in app/ or components/.
- lib/providers/bank.ts:3 - verifyAccount is a development stub and TODO in production.
- app/api/rewards/route.ts:10 - bank_accounts is read for display, but no UI saves one.

**What is missing:** Users cannot save or verify a bank account, and the withdrawal form can submit an unverified account with a forced name match.

**How to complete it:** Add bank account capture in Profile/Rewards backed by the save_bank_account RPC and verification adapter, enforce verified + name match + cooldown server-side, and remove the hardcoded flag.

#### U-17 - Rewards and withdrawals depend on RPCs and tables missing from the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** M | **External dependency:** None

**Evidence**
- app/api/rewards/route.ts:10-13 - calls wallet_summary and is_user_qualified and reads bank_accounts and withdrawals.
- app/api/withdrawals/route.ts uses create_withdrawal; app/api/cron/wallet-release/route.ts uses release_pending_ledger.
- None of these objects are defined in supabase/migrations (see C-01).

**What is missing:** Balance calculation, qualification gating, withdrawal creation and pending-credit release live only in the live database.

**How to complete it:** Restore the money features migration and add SQL tests for ledger integrity, idempotency and balance release.

### 4.12 Earn

#### U-18 - Earn page shows hardcoded demo offers, referral count, earnings and streak

**Status:** Placeholder | **Impact:** High | **Effort:** M | **External dependency:** Offerwall provider configuration

**Evidence**
- components/freebet/earn-workspace.tsx:15 - renders Offer "Quick survey" (150) and Offer "Try a new app" (300); "Your referrals" value is the literal 4; "Total earned" is formatNaira(150); the 7-day streak fills 4 days via index < 4.
- components/freebet/earn-workspace.tsx:16 - Offer is a static display component not backed by any API.
- Only /api/referrals/me is fetched on this page (line 15).

**What is missing:** Fabricated offer, count, earnings and streak values are presented to users as real account data.

**How to complete it:** Remove demo offers or label them as examples; load referral count and earnings from an API summary and streak from profile.streak_count or daily_activity.

### 4.13 Referrals

#### U-19 - Referral hub is wired but depends on tables and RPCs missing from the repo migrations

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- components/freebet/referral-hub.tsx:13 - general/promo tabs, balances, link sharing and referral log from /api/referrals/me.
- app/api/referrals/me/route.ts reads referrals, promo_campaigns and referral_program_state.
- These tables are not defined in supabase/migrations (see C-01).

**What is missing:** Referral links, balances and logs have no schema in the repository.

**How to complete it:** Restore the migration and test qualification evaluation and crediting.

### 4.14 Spin

#### U-20 - Spin page depends on missing schema/RPCs and cannot be launched because no admin event creation UI exists

**Status:** Partial | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- components/freebet/spin-wheel.tsx:10 - wheel segments are eight static alternating labels "Prize" and "Try again"; rotation uses server segmentIndex.
- app/api/spin/route.ts:13-24 - depends on spin_events, spin_results and spin_user (all absent from repo migrations, see A-14).
- components/admin/spin-panel.tsx:10 - no event creation form (A-13).

**What is missing:** There is no supported path from a clean deployment to a live spin event, and the wheel visuals do not reflect real prize amounts.

**How to complete it:** Restore the spin migration, add the admin create UI, and derive segment labels/amounts from the event configuration.

### 4.15 Profile

#### U-21 - Profile is read-only: no editing for nickname, phone, email, password or bank account

**Status:** Missing | **Impact:** High | **Effort:** M | **External dependency:** None

**Evidence**
- app/profile/page.tsx:27 - renders Account (nickname, phone, email, referral code), Weekly points history, Prize wins, Qualification history and Danger zone.
- app/profile/page.tsx:23 - the only actions are logout (header) and deactivate.
- No API route exists to update nickname, phone or email; app/api/bank-account/route.ts has no UI caller.

**What is missing:** Users cannot correct a phone number (which blocks phone verification and withdrawals) or change their bank account or password from the app.

**How to complete it:** Add profile edit endpoints and forms with re-authentication for sensitive fields, phone change triggering re-verification, password change, and the bank account section.

#### U-22 - Prize wins read awarded_at while the API returns created_at

**Status:** Broken | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/profile/page.tsx:27 - Prize wins rows render row.awarded_at.
- app/api/read-model/route.ts:122 - prize_awards select returns id, gameweek_id, rank, amount_naira, created_at, gameweeks(...) with no awarded_at field.

**What is missing:** The award date cell always falls back to its empty state because the field name does not exist in the response.

**How to complete it:** Read row.created_at (or alias it as awarded_at in the read model) and add a schema contract test between API and page.

### 4.16 Legal pages

#### U-23 - Legal pages render admin content or fallback copy, but their tables are missing from the repo migrations

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** Review by a qualified Nigerian lawyer

**Evidence**
- components/legal/legal-page.tsx:5 - renders published_content when present, otherwise the fallback children, and shows a draft banner when show_draft_banner is true.
- app/terms/page.tsx:6-9 - fallback terms copy is inline in source.
- lib/server/site-content.ts reads legal_pages, which is not defined in supabase/migrations (see C-01).

**What is missing:** Legal content cannot be stored or versioned from a clean database, and the inline fallback has not been legally reviewed (draft banner text says so).

**How to complete it:** Restore the legal tables, seed approved content, have counsel review it, then clear show_draft_banner.

### 4.17 PWA and offline

#### U-24 - PWA manifest, offline fallback and service-worker registration are implemented

**Status:** Complete | **Impact:** None | **Effort:** S | **External dependency:** None

**Evidence**
- app/manifest.ts:4-19 - name, colours and icons from settings.
- public/sw.js:1-20 - caches /offline.html and serves it when a navigation request fails.
- components/pwa-registration.tsx:7 - registers /sw.js only in production; app/layout.tsx:14 mounts it.
- app/layout.tsx:13 - viewport themeColor is hardcoded #22c55e instead of following settings.

**What is missing:** No functional gap in the offline shell; theme colour is out of sync with manifest themeColor and unrelated ad service-worker files exist in the repo (A-30).

**How to complete it:** Align viewport themeColor with settings and delete the unrelated ad service-worker files; verify offline behaviour on a production build.

### 4.18 Notifications and navigation

#### U-25 - Notification bell has no handler and no backing API

**Status:** Placeholder | **Impact:** Medium | **Effort:** M | **External dependency:** None

**Evidence**
- components/freebet/app-shell.tsx:49 - <Button aria-label="Notifications" variant="ghost" size="icon"><Bell /></Button> has no onClick.
- No /api/notifications route exists in app/api.

**What is missing:** The bell is inert and there is no in-app notification feed (only email outbox rows).

**How to complete it:** Add a notifications table/API and dropdown panel, or remove the bell until the feature is built.

#### U-26 - Header wallet balance always renders zero because the status API does not return a balance

**Status:** Broken | **Impact:** High | **Effort:** S | **External dependency:** None

**Evidence**
- components/freebet/app-shell.tsx:47 - formatNaira(user?.rewardBalanceNaira ?? 0).
- app/api/auth/status/route.ts:11 - profile select returns id, nickname, email, phone, email_verified, phone_verified, status, deactivated_at, streak_count, last_visit_date, boosters_bonus; no balance field.
- components/auth-provider.tsx:7, 21 - Credentials type declares rewardBalanceNaira but loadStatus never maps any balance.

**What is missing:** Every logged-in user sees a zero wallet in the header regardless of their actual reward credits.

**How to complete it:** Return the available balance from wallet_summary in /api/auth/status (or fetch a wallet endpoint in AppShell) and map it to rewardBalanceNaira.

#### U-27 - Mobile bottom navigation omits Spin and Earn

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- lib/config.ts:13 - NAV_ITEMS is Home, Fixtures, Leaderboard, Rewards, Profile.
- components/freebet/app-shell.tsx:57-62 - mobile nav renders NAV_ITEMS only.
- components/freebet/app-shell.tsx:50 - header links for Spin and Earn exist but are hidden below the sm breakpoint.

**What is missing:** Mobile users have no navigation entry to Spin or Earn.

**How to complete it:** Add Spin and Earn to the mobile navigation or an overflow menu.

## 5. Cross-cutting concerns

### 5.1 Database and migrations

#### C-01 - 24 tables and 15 RPCs used by app code are not defined in the repo migrations

**Status:** Partial | **Impact:** Blocker | **Effort:** L | **External dependency:** Access to the live Supabase schema to export the missing migrations

**Evidence**
- supabase/migrations/docs/sql-order.md:12-16 - lists 20261028000000_money_features.sql, 20261029000000_admin_config_tables.sql and 20261030000000_rate_limits_and_storage.sql as "intentionally not included here".
- Only seven migration files exist in supabase/migrations; they define 16 tables: app_config, audit_log, competitions, daily_activity, devices, fixtures, fraud_flags, gameweeks, league_members, leagues, predictions, prize_awards, profiles, teams, wallet_ledger, weekly_qualification.
- Tables referenced in code but absent from migrations (24): ad_networks, ad_placements, admin_sessions, admin_users, bank_accounts, delivery_logs, integration_logs, integration_settings, legal_pages, legal_versions, message_templates, notification_outbox, phone_otps, promo_campaigns, referral_program_state, referral_settlements, referrals, seo_pages, site_settings, spin_events, spin_results, user_balances, weekly_leaderboard, withdrawals.
- RPCs referenced in code but absent from migrations (15): admin_referral_program, admin_set_referral, admin_update_withdrawal, apply_offer_postback, consume_rate_limit, create_withdrawal, end_promo_campaign, evaluate_general_referrals, is_user_qualified, release_pending_ledger, save_bank_account, settle_general_referrals, spin_tick, spin_user, wallet_summary.
- RPCs defined and used: admin_fixture_prediction_stats, compute_weekly_qualification, record_prediction_activity, void_fixture_admin, weekly_payout_admin, weekly_payout_candidates.

**What is missing:** Core money, referral, spin, messaging, site content, ads, admin security and rate-limiting schema and functions are outside version control, so a clean environment cannot run the app.

**How to complete it:** Export the three missing migrations from the live project, commit them, rebuild a database from scratch, and add CI that applies all migrations and fails when a queried table or RPC is undefined.

#### C-02 - Rate limiting fails closed with 503 on every protected route when consume_rate_limit is missing

**Status:** Partial | **Impact:** Blocker | **Effort:** S | **External dependency:** None

**Evidence**
- lib/server/rate-limit.ts:16-23 - calls rpc consume_rate_limit and returns HTTP 503 whenever the call errors or returns falsy data.
- proxy.ts:9-23 - policies cover /api/admin/login, /api/predictions, /api/withdrawals, /api/spin, /api/visit, /api/bank-account*, /api/verification/*, /api/auth/* and /api/postbacks/*.
- consume_rate_limit is not defined in supabase/migrations (see C-01).

**What is missing:** Without the missing migration, normal auth, prediction, withdrawal and verification requests fail before reaching their handlers.

**How to complete it:** Restore the rate-limits migration and add a smoke test that a first request to /api/auth/status or /api/predictions returns a non-503 response.

### 5.2 Integrations

#### C-03 - Three provider adapters are stubs; email, SMS, ad snippets and AdGem postback are implemented in code

**Status:** Partial | **Impact:** High | **Effort:** L | **External dependency:** Football, airtime and bank provider accounts and contracts

**Evidence**
- Stubs: lib/providers/football.ts:3, lib/providers/airtime.ts:3-4, lib/providers/bank.ts:3-4 (details in A-06, A-19).
- Implemented in code: lib/providers/email.ts (nodemailer SMTP with caps), lib/providers/sms.ts (Termii-style /api/sms/send and /api/get-balance), lib/server/ad-snippets.ts (sanitised snippet parsing), lib/server/adgem-postback.ts and app/api/postbacks/[provider]/route.ts.
- Integration settings are encrypted at rest (lib/server/secrets.ts) but stored in integration_settings, which is missing from migrations (C-01).
- Not verifiable: provider accounts, credentials and contract terms.

**What is missing:** Automated fixtures and real payouts are impossible until the three adapters exist; every other provider call depends on the missing schema.

**How to complete it:** Prioritize adapters per the build order, implement sandbox tests for each, and confirm provider credentials are provisioned in Vercel.

### 5.3 Production readiness and security

#### C-04 - Admin login still logs temporary credential diagnostics (TODO-remove)

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- app/api/admin/login/route.ts:38-50 - "TODO-remove: temporary auth-path diagnostics" logs VERCEL_ENV, NODE_ENV, helper flags, hash source/format validity, admin row counts and TOTP presence on failed logins.
- No credential values are logged, but the block is marked temporary and runs on every failed production login.

**What is missing:** Temporary diagnostic logging left in the production auth path.

**How to complete it:** Remove the diagnostics block once admin login is stable and keep one generic failure log line.

#### C-05 - Root metadata sets noindex for every route that does not override it

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** Owner decision on launch SEO

**Evidence**
- app/layout.tsx:12 - robots: { index: false, follow: false } in generateMetadata.
- app/page.tsx:6 and app/terms/page.tsx:6 override robots per page; app/login, app/signup, app/verify and app/leaderboard do not.
- app/robots.ts:2 disallows /admin, /api, /login, /signup, /rewards, /profile, /predictions, /spin, /leaderboard; it does not reference ADMIN_PATH.

**What is missing:** Public pages without their own metadata stay noindex, and the robots disallow list protects the literal /admin path rather than the configured admin path.

**How to complete it:** Decide launch policy; default public pages to indexable, keep noindex on authenticated routes, and derive the admin disallow from ADMIN_PATH.

#### C-06 - Environment documentation gaps and one phantom variable

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- .env.example:26-27 documents ALLOW_MOCK_OTP, which no source file reads (the code uses NODE_ENV only - U-06).
- Used in code but missing from .env.example: ADGEM_POSTBACK_KEY, ADMIN_PASSWORD_HASH_B64, AD_FRAME_ORIGIN, AD_FRAME_SECRET, AD_SCRIPT_HOSTS, NEXT_PUBLIC_SITE_URL.
- References: lib/admin-auth.ts:88 (ADMIN_PASSWORD_HASH_B64), app/api/postbacks/[provider]/route.ts (ADGEM_POSTBACK_KEY), lib/server/ad-frame-token.ts (AD_FRAME_SECRET), app/ad-frame/route.ts (AD_FRAME_ORIGIN), app/api/admin/ads/diagnostics/route.ts (AD_SCRIPT_HOSTS), app/layout.tsx:12 (NEXT_PUBLIC_SITE_URL).

**What is missing:** Operators cannot configure the admin, ad-frame, CSP and postback features from the example file, and are told a mock-OTP switch exists when it does not.

**How to complete it:** Document every process.env reference with required/optional, environment scope and purpose; remove the phantom variable.

### 5.4 Testing

#### C-07 - Tests cover only ad-frame, CSP and admin preview session logic; no tests exist for money flows, auth, predictions or referrals

**Status:** Partial | **Impact:** High | **Effort:** L | **External dependency:** None

**Evidence**
- package.json test script: node --experimental-strip-types --test tests/*.test.mjs.
- tests/ has five files: ad-frame-security, ad-frame-token, admin-auth-preview, csp-report-utils, csp. Running pnpm test on the audited commit passed 26 of 26 tests.
- No test file references withdrawals, wallet_ledger, settlement, prizes, referrals, spin, predictions, OTP verification or notifications.
- scripts/test-ad-pages.ts, test-ad-snippets.ts and test-adgem-postback.ts are manual scripts not referenced by package.json.

**What is missing:** The highest-risk code paths (money, payouts, settlement, referral qualification, OTP) have no automated verification and several depend on untracked SQL.

**How to complete it:** Add unit tests for pure helpers and SQL/RPC integration tests against a Supabase branch database for ledger, withdrawal, settlement, referral, spin and OTP flows; run them in CI.

### 5.5 Observability

#### C-08 - No error tracking or alerting; failures are only written to console and admin audit has gaps

**Status:** Partial | **Impact:** Medium | **Effort:** M | **External dependency:** Optional error-monitoring service

**Evidence**
- Console-only error handling across routes, for example app/api/admin/overview/route.ts:14 and app/api/admin/login/route.ts:39.
- package.json has no error-tracking or OpenTelemetry dependency; @vercel/analytics is the only telemetry package.
- Audit coverage gaps: security mutations and withdrawal bulk/settings routes do not call writeAudit (A-03, A-20).
- Existing signals: audit_log, integration_logs and /api/csp-report, with cron routes /api/cron/qualification and /api/cron/wallet-release in vercel.json.

**What is missing:** Cron failures, provider failures and 5xx spikes have no alerting, and some privileged actions are not audited.

**How to complete it:** Add an error-monitoring SDK with alerts on cron and provider errors, surface CSP reports, and close the audit gaps.

### 5.6 Dead code and orphan endpoints

#### C-09 - Unused modules and mock artifacts remain in the repository

**Status:** Partial | **Impact:** Low | **Effort:** S | **External dependency:** None

**Evidence**
- No imports found for components/freebet/design-system.tsx, lib/types.ts, components/freebet/live-read-model.tsx or lib/admin-audit.ts (1-4).
- public/placeholder-logo.png, placeholder-logo.svg, placeholder-user.jpg, placeholder.jpg and placeholder.svg are unreferenced assets.
- sw-NVyQY.js in the repository root and public/5gvci-ad-service-worker.js are ad-network service-worker files (see A-30).

**What is missing:** Dead mock modules and third-party service-worker stubs create confusion about what is live.

**How to complete it:** Delete or wire the unused modules and assets, remove the rogue service workers, and add a lint rule that flags unreferenced modules.

#### C-10 - Several API routes have no UI caller

**Status:** Partial | **Impact:** Medium | **Effort:** S | **External dependency:** None

**Evidence**
- No references in app/ or components/ for: app/api/bank-account/route.ts, app/api/bank-account/verify/route.ts.
- Admin routes without a caller: referrals/settle/route.ts:4, referrals/rules/route.ts:6, referrals/[id]/route.ts:4, referrals/logs/export/route.ts:2, withdrawals/bulk/route.ts:3, withdrawals/settings/route.ts:8, fixtures/route.ts:22 (POST), spin/events/route.ts:6 (POST).
- Excluded because they are invoked externally or by infrastructure: /api/cron/*, /api/webhooks/bank, /api/auth/callback, /api/postbacks/*, /api/csp-report.

**What is missing:** Capabilities exist server-side but cannot be used by operators or users.

**How to complete it:** Pair each orphan route with a screen (see A-07, A-13, A-15, A-20, U-16) or delete it; add a route-to-UI checklist to PR review.

## 6. Recommended build order

### 6.1 Phase 0 - Unblock the database

**Goal:** Make a clean environment runnable and verifiable.

**Items**
- C-01 Restore the three missing migrations and run them from scratch
- C-02 Confirm consume_rate_limit and all RPC signatures match callers
- C-07 Add migration smoke tests

**Dependencies:** No dependencies. Everything else depends on this phase.

### 6.2 Phase 1 - Money integrity and payouts

**Goal:** Users can earn, see balances and withdraw; admins can pay or reject safely.

**Items**
- A-19 Implement airtime and bank adapters
- A-18 Expose send_api/pay_api and derive payout modes
- A-20, A-21 Bulk approve, rules UI and password dialogs
- A-22 Verify withdrawal RPC behaviour
- U-17 Verify wallet and withdrawal RPCs
- U-16 Bank account capture and verification
- U-26 Fix header balance
- U-15 Pagination on rewards
- A-10, A-25 Verify prizes and users views
- A-03 Audit security mutations

**Dependencies:** Phase 0; provider credentials for airtime and bank verification.

### 6.3 Phase 2 - Revenue and acquisition features

**Goal:** Fixtures, spin and referral programs are operable end to end.

**Items**
- A-06, A-05 Football adapter plus Sync and CSV
- A-07 Create-fixture UI
- A-08 Gameweek and catalog management
- A-13, A-11, A-12 Spin create UI, fraud view and outstanding metric
- A-15, A-16 Referrals admin workflows
- A-17 Promo campaign attribution (U-02 signup prerequisite)

**Dependencies:** Phase 0; football provider contract; decision on promo campaign launch.

### 6.4 Phase 3 - User-facing completeness and trust

**Goal:** No fabricated data or dead affordances in the user dashboard.

**Items**
- U-18 Replace Earn demo data with real values
- U-21 Profile editing and password change
- U-22 Fix award date field
- U-09 Qualification tracker accuracy
- U-13 Leaderboard prize display
- U-25 Notification bell or removal
- U-27 Mobile navigation
- U-20 Spin page polish
- A-26 Fix site preview route

**Dependencies:** Phase 0; Phase 1 for balance and withdrawal values; Phase 2 for spin.

### 6.5 Phase 4 - Governance, reporting and hardening

**Goal:** Operator visibility, auditability and launch hygiene.

**Items**
- A-24, A-28 Revenue tracking and ads reporting
- A-29 AdGem reversal handling
- A-30 Remove hardcoded ad tags, CSP hosts and rogue service workers
- A-23 Integration logs per provider
- A-33 SMS notification channel or relabel
- A-34 Rule editing in Settings
- A-35 Admin security schema verification
- C-04 Remove login diagnostics
- C-05 SEO policy
- C-06 Env documentation
- C-07 Expand test coverage
- C-08 Monitoring and alerts
- C-09, C-10 Dead code and orphan route cleanup

**Dependencies:** Phases 0-2 for adapters and data; finance decision for revenue sources.

## 7. Items checked and found complete

These features were reviewed and no incomplete marker was found in source. "Complete" is not a runtime guarantee; see section 9.

- A-09 Settlement preview and score entry wired to defined RPCs (runtime not executed).
- U-01 Landing page renders published settings and public prize rules.
- U-03 Signup form and Supabase signUp with profile metadata and trigger.
- U-05 Email verification page and resend flow.
- U-08 Forgot and reset password forms using Supabase Auth recovery.
- U-11 Fixtures browser with filters and prediction sheet.
- U-12 Predictions history page with pending/settled tabs.
- U-24 PWA manifest, offline page, service worker registration and offline fallback.
- Also verified as present and wired in code (status Partial only because of missing schema or noted gaps): Overview cards and recent activity, Audit log filters and detail dialog, Fixtures edit/postpone/void, Prizes qualification refresh and payout preview, Users search and credit adjustments, Settings editor with password dialog, Security admin/session/TOTP controls, Email and SMS providers/templates/logs/test, Ads networks/placements diagnostics, admin login with preview-environment guard (covered by passing tests/admin-auth-preview.test.mjs), security headers and CSP in next.config.mjs, cron authentication with CRON_SECRET in both cron routes, phone OTP hashing with OTP_HASH_SECRET, withdrawal idempotency key header in the user withdrawal form.

Complete findings by record: A-09, U-01, U-03, U-05, U-08, U-11, U-12, U-24.

## 8. Open questions for owner decisions

1. Where are migrations 20261028000000_money_features.sql, 20261029000000_admin_config_tables.sql and 20261030000000_rate_limits_and_storage.sql? Can they be committed to this repository, and who owns them?
2. Which airtime VTU and bank transfer providers are contracted, and who holds production credentials? Is automated payout approved for launch, or should manual mark-as-sent be the launch path (in which case A-18 is a Phase 4 item)?
3. Which football data provider is selected, and is the contract signed?
4. Revenue tracking (A-24, A-28): should figures be pulled from A-ADS, Adsterra, AdCash and AdGem APIs, or entered manually by finance? Who reconciles them?
5. Should the public site be indexable at launch? The root layout currently sets noindex for routes without page-level overrides (C-05).
6. Are the hardcoded Monetag/quge5 tags, CSP host allowlist and 5gvci service-worker files intentional legacy integrations, or should they be removed in favour of admin-managed snippets (A-30)?
7. Is a fixed mock OTP acceptable for preview environments only (opt-in via ALLOW_MOCK_OTP), and which environments count as preview (U-06)?
8. What is the intended scope of the notification bell: in-app feed, or should it be removed until email notifications are live (U-25)?
9. Are promotional referral campaigns launching at launch? If not, is hiding campaign creation acceptable while the API remains (A-15, A-17)?
10. Who owns legal content review and effective dates for terms, privacy, prize rules and responsible play (U-23)?
11. Confirm that admin access is intentionally limited to the secret ADMIN_PATH and that the value is set in Vercel; should there be a fallback access path (A-36)?
12. Current default qualification rules require 6 active days with 4 fixtures per day; should the Home tracker show 7 calendar days or the configured active-day window (U-09)?

## 9. Not verifiable from source

- Actual Supabase schema, applied migrations, RLS policies, views, triggers and stored data in the live project.
- Supabase Auth configuration: SMTP delivery, email confirmation settings, redirect allow-list, and whether confirmation emails arrive.
- Third-party accounts and credentials: football data provider, VTU.ng airtime, bank transfer provider, SMS sender ID and balance, SMTP mailbox, A-ADS, Adsterra, AdCash, AdGem, Monetag/quge5/5gvci.
- Runtime behaviour of RPCs and triggers: settlement, weekly payout, qualification computation, spin RNG, withdrawal state machine, ledger release, rate limiting.
- Vercel project settings: ADMIN_PATH, AD_FRAME_ORIGIN, AD_FRAME_SECRET, AD_SCRIPT_HOSTS, CRON_SECRET, NEXT_PUBLIC_SITE_URL and cron execution history.
- Whether the deployed CSP headers are applied as expected on Vercel and whether /api/csp-report receives violations.
- Actual ad revenue, postback delivery, offerwall completion and reconciliation.
- PWA offline behaviour and installability on real mobile browsers.
- Email/SMS deliverability and template rendering in a real client.
- Browser-level UX in the live app; this review did not execute the application or drive the UI.

---
Generated by `scripts/generate-incomplete-features-audit.mjs` from commit `1343b63` on 2026-12-28. Audit only; no application code was modified.
