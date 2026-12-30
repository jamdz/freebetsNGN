-- Email templates for the TRX manual payout queue events.
-- Idempotent. Apply manually in the Supabase SQL editor after
-- 20261231000000_tron_wallet_vault_and_rates.sql. Nothing runs automatically.
--
-- Events (also listed in lib/notifications.ts NOTIFICATION_EVENTS):
--   tron_withdrawal_approved  queued when an admin approves a TRX payout
--   tron_withdrawal_rejected  queued when an admin rejects a TRX payout (refund via RPC)
--   tron_withdrawal_sent      queued when the payout is later sent on-chain
-- withdrawal_tron_new_address is seeded by 20261229000000_tron_payouts.sql.

insert into public.message_templates (event_key, channel, enabled, subject, body)
select v.event_key, v.channel, v.enabled, v.subject, v.body
from (values
  ('tron_withdrawal_approved', 'email', true, 'Your TRX payout was approved',
   'Hi {nickname}, your TRX withdrawal {reference} for ₦{amount} was approved by our team. We will email you again as soon as it is sent to your wallet.'),
  ('tron_withdrawal_rejected', 'email', true, 'Your TRX withdrawal was declined',
   'Hi {nickname}, your TRX withdrawal {reference} was declined: {reason}. The amount was returned to your balance.'),
  ('tron_withdrawal_sent', 'email', true, 'Your TRX payout was sent',
   'Hi {nickname}, {amount} was sent to your TRON wallet for withdrawal {reference}.')
) as v(event_key, channel, enabled, subject, body)
where not exists (
  select 1 from public.message_templates t
  where t.event_key = v.event_key and t.channel = v.channel
);
