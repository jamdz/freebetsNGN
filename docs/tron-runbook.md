# TRX payout runbook

Operational guide for the native-TRX payout feature (TRON). No token or smart-contract code is involved: payouts are plain native TRX transfers signed by the vaulted hot wallet.

Related code:

- `lib/server/tron/` — config, wallet vault, signer, engine, automation, rate
- `app/api/admin/tron/` — admin API (wallet, settings, overview, queue, send, batch, rate, blocklist, automation)
- `app/api/cron/tron-payouts/route.ts` — cron entry point
- `supabase/migrations/20261229*` … `20261233*` — schema, vault, automation

---

## 1. Environment variables (names only)

Set these in Vercel. Never commit values to the repo.

| Name | Where | Notes |
| --- | --- | --- |
| `TRON_NETWORK` | Vercel env | `nile` (default when unset) or `mainnet`. Any other value is a misconfiguration and fails closed. `mainnet` is honoured only on Vercel Production. |
| `WALLET_ENCRYPTION_KEY` | Vercel env | Base64 of exactly 32 random bytes. Encrypts the payout private key (AES-256-GCM). No fallback secret: if missing/invalid, storing or decrypting a key is refused. |
| `TRONGRID_API_KEY` | Vercel env | Optional. Sent to TronGrid as `TRON-PRO-API-KEY`. |
| `ADMIN_PATH` | Vercel env | Secret path prefix of the admin console (rewritten internally). |
| `ADMIN_EMAIL` | Vercel env | Admin address; also the recipient of circuit-breaker alert emails. |
| `ADMIN_PASSWORD_HASH_B64` | Vercel env | Base64 of the bcrypt admin password hash (preferred over `ADMIN_PASSWORD_HASH`). |
| `ADMIN_PASSWORD_HASH` | Vercel env | Fallback for the bcrypt hash. |
| `ADMIN_SESSION_SECRET` | Vercel env | At least 32 chars; signs admin session cookies. Rotating it logs every admin out. |
| `CRON_SECRET` | Vercel env | Bearer token for `/api/cron/tron-payouts`. Rotating it invalidates the old cron calls. |
| `NEXT_PUBLIC_SUPABASE_URL` | Vercel env | Supabase project URL. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Vercel env | Supabase anon key (browser client only). |
| `SUPABASE_SERVICE_ROLE_KEY` | Vercel env | Server-only. Used by admin, cron and payout APIs; bypasses RLS, so treat as a root credential. |
| `NEXT_PUBLIC_SITE_URL` | Vercel env | Canonical site origin. |
| `AD_SCRIPT_HOSTS` | Vercel env | Public site ad script allowlist. Not used by admin routes (admin CSP ignores it). |
| `AD_FRAME_ORIGIN` | Vercel env | Ad frame origin for the public site. Not used by payout code. |

Platform-provided — do not set by hand:

| Name | Notes |
| --- | --- |
| `VERCEL_ENV` | `production` is the only environment where mainnet is allowed. |

GitHub (for the 15-minute cron workflow `.github/workflows/tron-payouts-cron.yml`):

| Name | Kind | Notes |
| --- | --- | --- |
| `SITE_URL` | Repository variable | Production origin, e.g. the deployed domain. |
| `CRON_SECRET` | Repository secret | Must equal the `CRON_SECRET` Vercel env value. |

`vercel.json` also keeps a once-daily Vercel cron hitting the same route, so both cron paths share one bearer secret and one run lock.

**Switching between Nile and mainnet:** set `TRON_NETWORK` to `nile` or `mainnet` in Vercel → Settings → Environment Variables for the **Production** environment, then redeploy Production. Mainnet is refused outside Vercel Production, so leave Preview/Development unset or `nile`. The wallet vault is per-network: a key saved on Nile is stamped `nile` and cannot pay mainnet items, so go to TRX Payouts → Payout wallet from the Production deployment and save a fresh mainnet key (password + TOTP). Payout items keep the network they were requested on and are only payable on a deployment configured for that network.

---

## 2. Nile test plan (testnet)

Nile is the default network and is allowed in every environment. Do the full test on **Nile before touching mainnet**.

> Admin console sessions: TRX Payouts reads and writes require a **stateful** admin session (database-backed). Vercel Preview deployments issue stateless preview sessions, so the TRX Payouts panel is intentionally locked there. Run the Nile test on the **Vercel Production deployment with `TRON_NETWORK` unset or `nile`**, or on a local production build (`pnpm build && pnpm start`).

### 2.1 Apply migrations

Apply in this order in the Supabase SQL editor (each is idempotent):

1. `20261229000000_tron_payouts.sql` — `withdrawals.method = 'tron'`, TRON tables, RLS on, `create_withdrawal` accepting `tron`, email templates.
2. `20261230000000_tron_payouts_service_role_only.sql` — revoke `anon`/`authenticated`, grant `service_role`.
3. `20261231000000_tron_wallet_vault_and_rates.sql` — encrypted wallet vault columns, settings columns, `fx_rate_log`.
4. `20261232000000_tron_manual_queue_emails.sql` — queue email templates.
5. `20261233000000_tron_payout_automation.sql` — `tron_payout_lock`, `tron_payout_batches`, pause-reason columns.

Sanity check (SQL editor):

```sql
select tablename, rowsecurity from pg_tables
 where schemaname = 'public'
   and (tablename like 'tron_%' or tablename = 'fx_rate_log')
 order by tablename;

select table_name, privilege_type, grantee
  from information_schema.role_table_grants
 where table_schema = 'public'
   and (table_name like 'tron_%' or table_name = 'fx_rate_log')
   and grantee in ('anon', 'authenticated');
```

Expect RLS `true` on every row and zero rows from the second query.

### 2.2 Create a Nile test wallet and fund it from the faucet

1. Generate a **throwaway Nile-only** keypair. Never reuse a mainnet key here, and never reuse this key on mainnet. Example with the installed TronWeb on a trusted machine:
   `node -e "import('tronweb').then(async ({TronWeb}) => { const a = await TronWeb.createAccount(); console.log(a.address.base58, a.privateKey) })"`
2. Fund that address with test TRX from a **Nile faucet**. Options change from time to time — try:
   - NileEx faucet: `https://nileex.io/join/getJoinPage`
   - TronGrid faucet: `https://www.trongrid.io/faucet`
   Some faucets require a login or a minimum account age. Confirm the funded address on the Nile explorer (`https://nile.tronscan.org`).
3. In TRX Payouts → **Payout wallet**, paste the private key, confirm with your admin password and authenticator code. Check the derived address, fingerprint and `nile` network badge. The key is write-only: it is encrypted and never returned again.

### 2.3 Configure settings (still paused)

Defaults are safe: `paused = true`, `mode = manual`, `automation_enabled = false`.

- Payout mode: **Manual**.
- Limits: set `max_per_withdrawal_ngn`, `per_user_daily_ngn`, `global_daily_ngn`, `batch_max_items`, `fee_buffer_sun`, `low_trx_alert_sun`, `review_threshold_ngn` to small test values.
- Rate: start with **Manual** rate mode (set TRX/USD and NGN/USD micro rates) or switch to **API** (CoinGecko) and press Refresh rate.
- Turn **TRX withdrawals for users** on (`tron_enabled`).
- Turn the **Kill switch** off (password + TOTP).

### 2.4 Walk the flows

1. **User request** — request a small TRX withdrawal with a valid `T...` address and `confirmed_native_trx: true`. Expect a `tron_payout_items` row in `awaiting_approval`, flagged `is_new_address = true` on first use.
2. **Approve** — queue → Approve (password + TOTP). Item becomes `approved`; withdrawal becomes `approved`; user gets the approved email.
3. **Send** — queue → Send (password + TOTP). Expect a txid, item `sent`, withdrawal `sent`, and a link to `nile.tronscan.org`. Clicking Send again returns the same sent state and never builds a second transaction.
4. **Reject** — on another request, Reject with a reason. Expect item `cancelled`, withdrawal `rejected`, and the balance refunded by the existing RPC.
5. **Blocklist** — block an address (password + TOTP). A new request to it must be refused; unblock restores it.
6. **Rate / amount guard** — switch rate mode or change the manual rate enough to exceed the deviation threshold; the payout should move to `manual_review` instead of sending.
7. **Kill switch** — pause, then try to send: refused. Mode → Manual is instant (stateful session only) so automation can always be stopped; resuming and all other changes need password + TOTP.
8. **Automatic lane** — set mode Automatic (type `AUTOMATE`), enable automation, then trigger the cron manually:
   `curl -H "Authorization: Bearer <CRON_SECRET>" https://<site>/api/cron/tron-payouts`
   Verify: a `tron_payout_batches` row; new addresses / new accounts / above-threshold requests held in `manual_review`; only eligible requests sent.
9. **Circuit breaker** — set `low_trx_alert_sun` above the current balance and run the cron again. Expect `paused = true` with `paused_reason = low_balance`, a batch row with `breaker_tripped = true`, and an email to `ADMIN_EMAIL`. Restore the setting and resume with password + TOTP.
10. **Reconciliation** — during any send, an in-flight `sending` item is reconciled (status check) rather than re-sent: the stored signed transaction is reused verbatim until it is confirmed, or fails and refunds once provably expired. An item that is already confirmed on Tronscan can be finalized at any time with **Check status** in the queue (password + TOTP, works while paused): it reads the existing txid from the chain, marks the item and withdrawal `sent` and notifies the user, and never signs or broadcasts a new transaction. The 15-minute cron also reconciles stale `sending` items.

### 2.5 After the Nile test

- Reject or cancel any leftover pending test requests.
- Do **not** carry the Nile key forward. Generate a fresh mainnet wallet for go-live.

---

## 3. Mainnet go-live checklist

- [ ] All five migrations applied and verified (RLS on, no `anon`/`authenticated` privileges, `service_role` granted).
- [ ] Vercel **Production** env: `TRON_NETWORK` → `mainnet`; `WALLET_ENCRYPTION_KEY` set to a fresh 32-byte base64 value (not one used for testing); `TRONGRID_API_KEY`, `CRON_SECRET`, `ADMIN_*`, `SUPABASE_*`, `NEXT_PUBLIC_SITE_URL` set.
- [ ] Preview and Development env: `TRON_NETWORK` left unset or `nile`; no mainnet wallet key stored there (mainnet writes are refused outside Production).
- [ ] Admin: `ADMIN_EMAIL` reaches you; at least one active admin with TOTP enrolled; `ADMIN_PASSWORD_HASH_B64` set; `ADMIN_SESSION_SECRET` set (≥ 32 chars).
- [ ] GitHub repo variable `SITE_URL` and secret `CRON_SECRET` set for the 15-minute cron; `vercel.json` daily cron kept as fallback.
- [ ] Fresh **mainnet** wallet generated on a trusted/offline machine, never used on Nile; private key backed up offline; key stored in TRX Payouts **from Production only** (password + TOTP; type `REPLACE KEY` when replacing an existing row).
- [ ] Wallet funded with native TRX (see §6) and balance visible on the Balance card with a fresh rate.
- [ ] Settings while still paused: mode Manual, automation off, caps (`max_per_withdrawal_ngn`, `per_user_daily_ngn`, `global_daily_ngn`), `review_threshold_ngn`, `batch_max_items`, `fee_buffer_sun`, `low_trx_alert_sun`, rate mode and `markup_pct`, explorer base.
- [ ] One small real payout to an address you control (e.g. a personal wallet): approve → send → confirm on Tronscan → confirm `sent` status, txid and user email.
- [ ] Enable **TRX withdrawals for users**, resume the kill switch (password + TOTP).
- [ ] Run in Manual mode for the first day, checking the queue, batch log and Balance card.
- [ ] Only then consider Automatic mode: set a real `review_threshold_ngn`, type `AUTOMATE`, enable automation, watch the first cron runs and the circuit breaker.
- [ ] Incident procedures (§5) read and understood by every admin.

---

## 4. Key rotation

The vault holds exactly one wallet key. Rotation is three steps: **new wallet → move funds → replace key**. The old key is overwritten by the replace, so move the funds first.

1. **Create the new wallet**
   - Generate a brand-new keypair on a trusted/offline machine.
   - Never reuse a Nile key or an old key. Record the new key in your offline backup until it is stored.
2. **Stop the old wallet from sending**
   - TRX Payouts → **Pause payouts** (password + TOTP). Switch **Mode → Manual** (instant) so automation cannot stage anything.
   - Let in-flight items settle: click **Check status** until no item is `sending`. Already-signed transactions stay valid and can still be broadcast; they do not need the wallet key to be rebroadcast.
3. **Move the funds**
   - Sweep the TRX balance from the old address to the new address, leaving a small margin for any in-flight transaction fees.
   - Confirm the transfer on Tronscan before continuing. Keep the old private key offline until the old address is empty and you have decided to abandon it; only then destroy it.
4. **Replace the key**
   - TRX Payouts → **Payout wallet** → paste the new private key → confirm with your admin password and authenticator code → type `REPLACE KEY`.
   - Verify the new address, fingerprint and network on the card. The old ciphertext is overwritten; the old key is no longer in the vault.
   - Audit log records `replace_tron_wallet_key` with the fingerprint only.
5. **Finish**
   - Top up the new wallet if the sweep did not cover the payout buffer (§6).
   - Optionally add the old address to the blocklist if it may be compromised.
   - Resume the kill switch (password + TOTP) and consider re-enabling payouts.

### Rotating `WALLET_ENCRYPTION_KEY`

If the env key itself must change (suspected leak, periodic rotation):

1. Pause payouts, mode Manual.
2. Replace `WALLET_ENCRYPTION_KEY` in Vercel Production with a new 32-byte base64 value and redeploy.
3. Signing now fails (the old row cannot be decrypted). Immediately open TRX Payouts → Payout wallet and re-enter the same private key (type `REPLACE KEY`) so the row is re-encrypted under the new env key.
4. Verify the address, resume payouts, and confirm a small payout.

---

## 5. Incident response

### Step 1 — Pause (stop the bleeding)

- **TRX Payouts → Pause payouts** (admin password + TOTP). This immediately refuses new TRX withdrawal requests, blocks admin sends, stops automatic staging and makes cron batches no-op. In-flight broadcasts still reconcile safely.
- If TOTP is unavailable: switch **Mode → Manual** (`POST /api/admin/tron/automation`) — it only downgrades and needs just the stateful admin session.
- Turn **TRX withdrawals for users** off (`tron_enabled`) to hide the option while you investigate.
- Optionally disable the GitHub workflow **TRX payout cron** (Actions → Disable workflow) while you work.

### Step 2 — Contain the wallet (if key compromise is suspected)

- Assume the key is leaked **now**: sweep the wallet balance to a new wallet you control immediately (with your own TRON tooling, not through the app), then run **key rotation** (§4) to replace the vault key.
- Blocklist any attacker address seen in `tron_payout_items` or on Tronscan.
- Review `tron_payout_items` (txid, address, final_trx_sun, sent_at), `tron_payout_batches` and `audit_log` for sends nobody approved.
- Note which txs are confirmed on-chain; only then decide which withdrawals need manual reconciliation with users.

### Step 3 — Revoke sessions and credentials

- Admin console → **Security**: revoke the affected sessions (single-session revoke or "revoke others").
- Change the admin password (update `ADMIN_PASSWORD_HASH_B64`, or the `admin_users` row) and revoke all sessions again.
- Rotate `ADMIN_SESSION_SECRET` in Vercel and redeploy — every admin cookie (including preview stateless ones) is invalidated.
- If `CRON_SECRET` leaked: rotate it in Vercel **and** in the GitHub repo secret, then redeploy.
- If `WALLET_ENCRYPTION_KEY` leaked: rotate it and re-enter the wallet key (§4).
- If `SUPABASE_SERVICE_ROLE_KEY` leaked: rotate it in the Supabase dashboard and update Vercel, then redeploy.

### Step 4 — Recover and review

- Restore settings to conservative values, verify the wallet address/fingerprint, and resume only with password + TOTP.
- Re-run the checks in §2.4 on a small amount before returning to normal volume.
- Write up: timeline, txids, sessions revoked, keys rotated, user impact, follow-ups.

---

## 6. Top-up procedure

The hot wallet pays `amount + chain fee + fee_buffer_sun` for every payout and must stay above `low_trx_alert_sun`, or the circuit breaker pauses automatic payouts (`low_balance`).

1. **Copy the address** from TRX Payouts → **Payout wallet** (Copy address or the QR, which encodes the public address only). Confirm the network badge is `mainnet` and the address starts with `T` and matches the explorer.
2. **Send native TRX only** — never TRC-20 tokens. Send from an account you control (exchange withdrawal or your own wallet) on the TRON mainnet.
3. **Size the top-up:**
   - sum of payouts currently `approved` or `sending`
   - × `batch_max_items` worth of safety: at least `fee_buffer_sun` per payout, plus the chain's new-account activation fee for recipients that are not yet activated (the fee estimator reads it from chain parameters)
   - keep the result comfortably above `low_trx_alert_sun`
4. **Timing:** topping up while paused is safest; topping up while active is safe too — the balance check reads the live balance (30-second cache) before every send.
5. **Verify:** wait for confirmations, open TRX Payouts → **Refresh**, and check the Balance card's TRX balance and value.
6. **If the breaker paused for `low_balance`:** after the top-up, resume from the Kill switch card with your password and authenticator code.
7. **Never** top up from a user's withdrawal address or a blocklisted address, and never reuse the wallet address as a user payout destination (the address policy rejects it).
