-- Pedidos nativo (9038 + 9040): references per company, optimistic edits,
-- origins kept apart, change requests and history, writes only by the
-- server. Synthetic data only.
BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SELECT plan(46);

INSERT INTO auth.users (id, email, raw_user_meta_data) VALUES
  ('81000000-0000-4000-8000-000000000001', 'native-a@example.invalid', '{}'),
  ('81000000-0000-4000-8000-000000000002', 'native-b@example.invalid', '{}'),
  ('81000000-0000-4000-8000-000000000003', 'native-c@example.invalid', '{}');
SELECT set_config('test.na', account_id::text, true) FROM public.profiles WHERE user_id = '81000000-0000-4000-8000-000000000001';
SELECT set_config('test.nb', account_id::text, true) FROM public.profiles WHERE user_id = '81000000-0000-4000-8000-000000000002';
SELECT set_config('test.nc', account_id::text, true) FROM public.profiles WHERE user_id = '81000000-0000-4000-8000-000000000003';
INSERT INTO public.aglabs_account_modules(account_id, module_key) VALUES
  (current_setting('test.na')::uuid, 'orders'), (current_setting('test.nb')::uuid, 'orders');
INSERT INTO public.contacts(id, account_id, user_id, phone, name) VALUES
  ('82000000-0000-4000-8000-000000000001', current_setting('test.na')::uuid,
   '81000000-0000-4000-8000-000000000001', '15551118001', 'Native A'),
  ('82000000-0000-4000-8000-000000000002', current_setting('test.nb')::uuid,
   '81000000-0000-4000-8000-000000000002', '15551118002', 'Native B');
INSERT INTO public.conversations(id, account_id, user_id, contact_id) VALUES
  ('83000000-0000-4000-8000-000000000001', current_setting('test.na')::uuid,
   '81000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000001'),
  ('83000000-0000-4000-8000-000000000002', current_setting('test.nb')::uuid,
   '81000000-0000-4000-8000-000000000002', '82000000-0000-4000-8000-000000000002');

CREATE FUNCTION pg_temp.new_order(acc text, conv uuid DEFAULT NULL, stage text DEFAULT 'recebido')
RETURNS text LANGUAGE sql SECURITY INVOKER AS $$
  SELECT reference FROM public.aglabs_order_create(current_setting(acc)::uuid, conv, NULL,
    jsonb_build_object('status', stage, 'customer_name', 'Cliente', 'summary', '2 buquês',
      'fulfillment', 'delivery', 'amount_cents', 4590), true, NULL);
$$;

-- Only the server writes.
SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT pg_temp.new_order('test.na')$$, '42501', NULL, 'a session cannot create orders directly');
RESET ROLE;

SET LOCAL ROLE service_role;
SELECT is(pg_temp.new_order('test.na', '83000000-0000-4000-8000-000000000001'), 'P-0001', 'first native order is P-0001');
SELECT is(pg_temp.new_order('test.na'), 'P-0002', 'references follow per company');
SELECT is(pg_temp.new_order('test.nb'), 'P-0001', 'another company starts its own numbering');
SELECT throws_ok($$SELECT pg_temp.new_order('test.nc')$$, '42501', NULL, 'no orders without the module');
SELECT throws_ok($$SELECT pg_temp.new_order('test.na', '83000000-0000-4000-8000-000000000002')$$, '23503', NULL,
  'cannot link a conversation of another company');
SELECT throws_ok($$SELECT pg_temp.new_order('test.na', NULL, 'concluido')$$, '22023', NULL, 'a new order starts open');
SELECT is((SELECT origin || '/' || currency || '/' || source_revision FROM public.aglabs_order_snapshots
  WHERE account_id = current_setting('test.na')::uuid AND reference = 'P-0001'), 'crm/BRL/1', 'native order is crm, BRL, revision 1');

SELECT is((SELECT contact_id FROM public.aglabs_order_snapshots
  WHERE account_id = current_setting('test.na')::uuid AND reference = 'P-0001'),
  '82000000-0000-4000-8000-000000000001'::uuid, 'the conversation names the customer');
SELECT throws_ok($$SELECT public.aglabs_order_create(current_setting('test.na')::uuid,
  '83000000-0000-4000-8000-000000000001', '82000000-0000-4000-8000-000000000002', '{"summary":"x"}'::jsonb, false, NULL)$$,
  '23503', NULL, 'a contact that is not the conversation''s is refused');
SELECT throws_ok($$SELECT public.aglabs_order_create(current_setting('test.na')::uuid,
  NULL, '82000000-0000-4000-8000-000000000002', '{"summary":"x"}'::jsonb, false, NULL)$$,
  '23503', NULL, 'cannot attach a contact of another company');
SELECT set_config('test.order', id::text, true) FROM public.aglabs_order_snapshots
WHERE account_id = current_setting('test.na')::uuid AND reference = 'P-0001';
SELECT is(public.aglabs_order_update(current_setting('test.na')::uuid, current_setting('test.order')::uuid, 1,
  '{"status":"concluido","customer_name":"Cliente","summary":"2 buquês","fulfillment":"pickup"}'::jsonb, NULL), 'updated', 'team moves the order');
SELECT ok((SELECT finalized_at IS NOT NULL AND currency IS NULL AND source_revision = 2 FROM public.aglabs_order_snapshots
  WHERE id = current_setting('test.order')::uuid), 'terminal stage sets finalization, cleared amount clears currency');
SELECT is(public.aglabs_order_update(current_setting('test.na')::uuid, current_setting('test.order')::uuid, 1,
  '{"status":"cancelado","customer_name":"Cliente","summary":"2 buquês"}'::jsonb, NULL), 'stale', 'an old revision cannot overwrite');
SELECT is(public.aglabs_order_update(current_setting('test.nb')::uuid, current_setting('test.order')::uuid, 2,
  '{"status":"cancelado","customer_name":"Cliente","summary":"2 buquês"}'::jsonb, NULL), 'not_found', 'another company cannot edit it');
SELECT is(public.aglabs_order_update(current_setting('test.na')::uuid, current_setting('test.order')::uuid, 2,
  '{"status":"pronto","customer_name":"Cliente","summary":"2 buquês"}'::jsonb, NULL), 'updated', 'reopening is allowed');
SELECT is((SELECT finalized_at FROM public.aglabs_order_snapshots WHERE id = current_setting('test.order')::uuid),
  NULL, 'reopened order leaves the history');

-- Origins do not mix.
SELECT is(public.aglabs_apply_order_snapshot(current_setting('test.na')::uuid, 'P-0001', 99, NULL, 'cancelado',
  NULL, NULL, NULL, NULL, NULL, false, now() - interval '1 hour', now(), now()), false,
  'the external projection does not overwrite a native order');
SELECT ok(public.aglabs_apply_order_snapshot(current_setting('test.na')::uuid, 'EXT-01', 1, NULL, 'recebido',
  NULL, NULL, NULL, NULL, NULL, false, now() - interval '1 hour', now()), 'external orders still import');
SELECT set_config('test.ext', id::text, true) FROM public.aglabs_order_snapshots
WHERE account_id = current_setting('test.na')::uuid AND reference = 'EXT-01';
SELECT is(public.aglabs_order_update(current_setting('test.na')::uuid, current_setting('test.ext')::uuid, 1,
  '{"status":"confirmado","summary":"x"}'::jsonb, NULL), 'external', 'imported orders are read-only in the CRM');
SELECT is(public.aglabs_order_request_change(current_setting('test.na')::uuid, current_setting('test.ext')::uuid,
  'trocar', NULL, 'agent'), 'external', 'imported orders take no change requests');

-- History (9040).
SELECT is((SELECT string_agg(kind || ':' || status, ',' ORDER BY id) FROM public.aglabs_order_events
  WHERE order_id = current_setting('test.order')::uuid), 'created:recebido,status:concluido,edited:concluido,status:pronto,edited:pronto',
  'history records creation, stages and edits');

-- Change requests (9040): one pending per order, the newest wins.
SELECT is(public.aglabs_order_request_change(current_setting('test.na')::uuid, current_setting('test.order')::uuid,
  'Trocar para sábado', '{"scheduled_date":"2026-12-19"}'::jsonb, 'agent'), 'requested', 'the agent asks for a change');
SELECT is(public.aglabs_order_request_change(current_setting('test.na')::uuid, current_setting('test.order')::uuid,
  'Trocar para sábado de manhã', '{"scheduled_date":"2026-12-19","scheduled_slot":"manhã"}'::jsonb, 'agent'), 'requested',
  'a second request replaces the first');
SELECT is((SELECT string_agg(status, ',' ORDER BY status) FROM public.aglabs_order_changes
  WHERE order_id = current_setting('test.order')::uuid), 'pending,superseded', 'only the newest change stays pending');
SELECT set_config('test.change', id::text, true) FROM public.aglabs_order_changes
WHERE order_id = current_setting('test.order')::uuid AND status = 'pending';
SELECT is(public.aglabs_order_decide_change(current_setting('test.nb')::uuid, current_setting('test.change')::uuid, true, NULL),
  'not_found', 'another company cannot decide it');
SELECT is(public.aglabs_order_decide_change(current_setting('test.na')::uuid, current_setting('test.change')::uuid, true,
  '81000000-0000-4000-8000-000000000001'), 'approved', 'the team approves');
SELECT is((SELECT scheduled_date || ' ' || scheduled_slot || ' r' || source_revision FROM public.aglabs_order_snapshots
  WHERE id = current_setting('test.order')::uuid), '2026-12-19 manhã r4', 'approval applies the data and bumps the revision');
SELECT is(public.aglabs_order_decide_change(current_setting('test.na')::uuid, current_setting('test.change')::uuid, false, NULL),
  'decided', 'a decided change cannot be decided again');
SELECT is((SELECT kind || '/' || (actor_user_id IS NOT NULL) FROM public.aglabs_order_events
  WHERE order_id = current_setting('test.order')::uuid ORDER BY id DESC LIMIT 1), 'change_approved/true',
  'the decision is in the history with who made it');
SELECT is(public.aglabs_order_request_change(current_setting('test.na')::uuid, current_setting('test.order')::uuid,
  'Não quero mais', NULL, 'agent'), 'requested', 'a new request after a decision is fine');
SELECT set_config('test.change2', id::text, true) FROM public.aglabs_order_changes
WHERE order_id = current_setting('test.order')::uuid AND status = 'pending';
SELECT is(public.aglabs_order_decide_change(current_setting('test.na')::uuid, current_setting('test.change2')::uuid, false, NULL),
  'declined', 'the team may not approve');
SELECT is((SELECT scheduled_slot FROM public.aglabs_order_snapshots WHERE id = current_setting('test.order')::uuid),
  'manhã', 'a declined change leaves the order as it was');
SELECT is(public.aglabs_order_update(current_setting('test.na')::uuid, current_setting('test.order')::uuid, 4,
  '{"status":"cancelado","customer_name":"Cliente","summary":"2 buquês","cancel_reason":"Cliente desistiu"}'::jsonb, NULL),
  'updated', 'cancel with a reason');
SELECT is(public.aglabs_order_request_change(current_setting('test.na')::uuid, current_setting('test.order')::uuid,
  'trocar', NULL, 'agent'), 'closed', 'a finished order takes no change requests');

-- New-order notice type.
SELECT lives_ok($$INSERT INTO public.notifications(account_id, user_id, type, title)
  VALUES (current_setting('test.na')::uuid, '81000000-0000-4000-8000-000000000001', 'order_created', 'Novo pedido')$$,
  'order_created notices are accepted');
SELECT lives_ok($$INSERT INTO public.notifications(account_id, user_id, type, title)
  VALUES (current_setting('test.na')::uuid, '81000000-0000-4000-8000-000000000001', 'order_change_requested', 'Alteração')$$,
  'order_change_requested notices are accepted');
RESET ROLE;

SET LOCAL ROLE authenticated;
SELECT throws_ok($$SELECT public.aglabs_order_request_change(current_setting('test.na')::uuid,
  current_setting('test.order')::uuid, 'x', NULL, 'team')$$, '42501', NULL, 'a session cannot request changes directly');
SELECT throws_ok($$INSERT INTO public.aglabs_order_events(account_id, order_id, kind)
  VALUES (current_setting('test.na')::uuid, current_setting('test.order')::uuid, 'edited')$$, '42501', NULL,
  'a session cannot write the history');
SELECT is((SELECT count(*) FROM public.aglabs_order_changes), 0::bigint, 'no session, no changes visible');
RESET ROLE;

SELECT is((SELECT count(*) FROM public.aglabs_order_counters WHERE account_id = current_setting('test.nc')::uuid),
  0::bigint, 'a company without the module gets no counter');

-- Minimum padding must never truncate the per-company counter.
SET LOCAL ROLE service_role;
UPDATE public.aglabs_order_counters SET last_number = 999 WHERE account_id = current_setting('test.na')::uuid;
SELECT is(pg_temp.new_order('test.na'), 'P-1000', 'four-digit references remain unchanged');
UPDATE public.aglabs_order_counters SET last_number = 9998 WHERE account_id = current_setting('test.na')::uuid;
SELECT is(pg_temp.new_order('test.na'), 'P-9999', 'last four-digit reference is preserved');
SELECT is(pg_temp.new_order('test.na'), 'P-10000', 'the next order keeps all five digits without colliding with P-1000');
SELECT is(pg_temp.new_order('test.na'), 'P-10001', 'numbering continues after ten thousand');
UPDATE public.aglabs_order_counters SET last_number = 99999998 WHERE account_id = current_setting('test.na')::uuid;
SELECT is(pg_temp.new_order('test.na'), 'P-99999999', 'the complete supported eight-digit counter is preserved');
RESET ROLE;

SELECT * FROM finish();
ROLLBACK;
