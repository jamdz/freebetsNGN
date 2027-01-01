# SQL migration order

Apply the migration files in this order:

1. `20261020000000_core_backend.sql`
2. `20261022000000_predictions_optional_scores.sql`
3. `20261023000000_remove_leagues.sql`
4. `20261024000000_prize_awards_created_at.sql`
5. `20261025000000_admin_operations.sql`
6. `20261026000000_admin_operations_fixes.sql`
7. `20261027000000_admin_list_helpers.sql`
8. `20261028000000_money_features.sql`
9. `20261029000000_admin_config_tables.sql`
10. `20261030000000_rate_limits_and_storage.sql`
11. `20261229000000_tron_payouts.sql` — TRX (TRON) payouts: adds `withdrawals.method = 'tron'`, the `tron_payout_*` / `tron_blocked_addresses` tables, the TRX email templates, and replaces `create_withdrawal` so it accepts `'tron'`. Apply it manually; the app degrades to "TRX withdrawals are temporarily unavailable" until it is applied.
12. `20261234000000_spin_schema_baseline.sql` — Spin the Wheel baseline schema: idempotent mirror of production for `spin_events`, `spin_results`, the RLS policy, `check_spin_event_cap` trigger, `is_user_qualified`, `spin_tick` and `spin_user` (service_role only). Apply manually; do not edit the file.

The files numbered 8–10 are listed for order tracking only and are intentionally not included here.
