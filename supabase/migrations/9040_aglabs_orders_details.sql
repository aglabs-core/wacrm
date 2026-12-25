-- AG LABS: Pedidos nativo, segunda etapa (genérico para qualquer comércio).
--
-- 9038 guardou o pedido nativo como um resumo em texto. Para a folha de
-- impressão, para a entrega agendada e para a conferência de alterações, o
-- pedido criado no Tom CRM (origin 'crm') passa a ter dados próprios:
--   - itens (quantidade, descrição, valor unitário, observação), data e
--     horário combinados, endereço, taxa de entrega, forma e situação do
--     pagamento, observações e motivo do cancelamento;
--   - aglabs_order_changes: o cliente pede uma alteração (pelo agente), a
--     equipe aprova (os dados propostos entram no pedido) ou não aprova (a
--     equipe fala com o cliente). Uma alteração pendente por pedido; a mais
--     nova substitui a anterior;
--   - aglabs_order_events: histórico do pedido (criado, etapa, edição,
--     alteração pedida, aprovada ou não), com quem fez.
-- Pedidos importados (origin 'external') não mudam: continuam só leitura.
-- Escrita só pelo servidor (service_role), como em 9038; leitura para quem
-- já lê os pedidos da empresa.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.aglabs_order_snapshots
  ADD COLUMN items jsonb CHECK (items IS NULL OR (jsonb_typeof(items) = 'array'
    AND jsonb_array_length(items) BETWEEN 1 AND 50)),
  ADD COLUMN scheduled_date date,
  ADD COLUMN scheduled_slot text CHECK (char_length(scheduled_slot) BETWEEN 1 AND 40),
  ADD COLUMN delivery_address text CHECK (char_length(delivery_address) BETWEEN 1 AND 500),
  ADD COLUMN delivery_fee_cents integer CHECK (delivery_fee_cents BETWEEN 0 AND 100000000),
  ADD COLUMN payment_method text CHECK (payment_method IN ('pix', 'card', 'cash', 'other')),
  ADD COLUMN payment_status text CHECK (payment_status IN ('pending', 'paid')),
  ADD COLUMN notes text CHECK (char_length(notes) BETWEEN 1 AND 1000),
  ADD COLUMN cancel_reason text CHECK (char_length(cancel_reason) BETWEEN 1 AND 300),
  ADD CONSTRAINT aglabs_order_snapshots_account_id_id_key UNIQUE (account_id, id);

CREATE INDEX aglabs_orders_scheduled_idx
  ON public.aglabs_order_snapshots (account_id, scheduled_date)
  WHERE scheduled_date IS NOT NULL AND status NOT IN ('concluido', 'cancelado');

CREATE TABLE public.aglabs_order_changes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL,
  order_id uuid NOT NULL,
  description text NOT NULL CHECK (char_length(description) BETWEEN 1 AND 1000),
  proposed jsonb CHECK (proposed IS NULL OR jsonb_typeof(proposed) = 'object'),
  requested_by text NOT NULL CHECK (requested_by IN ('agent', 'team')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'declined', 'superseded')),
  created_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  decided_at timestamptz,
  decided_by uuid REFERENCES auth.users(id) ON DELETE SET NULL,
  CHECK ((status = 'pending') = (decided_at IS NULL)),
  CONSTRAINT aglabs_order_changes_order_fk FOREIGN KEY (account_id, order_id)
    REFERENCES public.aglabs_order_snapshots(account_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX aglabs_order_changes_one_pending
  ON public.aglabs_order_changes (order_id) WHERE status = 'pending';
CREATE INDEX aglabs_order_changes_order_idx
  ON public.aglabs_order_changes (account_id, order_id, created_at DESC);

CREATE TABLE public.aglabs_order_events (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL,
  order_id uuid NOT NULL,
  at timestamptz NOT NULL DEFAULT statement_timestamp(),
  kind text NOT NULL CHECK (kind IN (
    'created', 'status', 'edited', 'change_requested', 'change_approved', 'change_declined'
  )),
  status text,
  -- To profiles (not auth.users) so the panel can show who did it.
  actor_user_id uuid CONSTRAINT aglabs_order_events_actor_profile_fk
    REFERENCES public.profiles(user_id) ON DELETE SET NULL,
  by_agent boolean NOT NULL DEFAULT false,
  CONSTRAINT aglabs_order_events_order_fk FOREIGN KEY (account_id, order_id)
    REFERENCES public.aglabs_order_snapshots(account_id, id) ON DELETE CASCADE
);
CREATE INDEX aglabs_order_events_order_idx ON public.aglabs_order_events (account_id, order_id, at);

ALTER TABLE public.aglabs_order_changes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.aglabs_order_events ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.aglabs_order_changes, public.aglabs_order_events
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.aglabs_order_changes, public.aglabs_order_events TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.aglabs_order_changes TO service_role;
GRANT SELECT, INSERT ON TABLE public.aglabs_order_events TO service_role;

-- Same rule as the orders themselves (9025): the module table only shows
-- the caller's own companies, so this reads "member of a company with Pedidos".
CREATE POLICY order_changes_read_with_grant ON public.aglabs_order_changes FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.aglabs_account_modules m
    WHERE m.account_id = aglabs_order_changes.account_id AND m.module_key = 'orders'));
CREATE POLICY order_events_read_with_grant ON public.aglabs_order_events FOR SELECT TO authenticated
  USING (EXISTS (SELECT 1 FROM public.aglabs_account_modules m
    WHERE m.account_id = aglabs_order_events.account_id AND m.module_key = 'orders'));

ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check,
  DROP CONSTRAINT IF EXISTS notifications_handoff_payload_check,
  ADD CONSTRAINT notifications_type_check CHECK (type IN (
    'conversation_assigned', 'ai_handoff', 'agent_handoff_requested', 'order_created', 'order_change_requested'
  )),
  ADD CONSTRAINT notifications_handoff_payload_check CHECK (
    (type = 'agent_handoff_requested' AND handoff_event_id IS NOT NULL AND conversation_id IS NOT NULL)
    OR (type IN ('conversation_assigned', 'ai_handoff', 'order_created', 'order_change_requested')
      AND handoff_event_id IS NULL)
  );

-- The 9038 signatures carried only the summary fields; replaced by one
-- fields object so new details do not keep growing the argument list.
DROP FUNCTION public.aglabs_order_create(uuid,uuid,uuid,text,text,text,integer,text,boolean);
DROP FUNCTION public.aglabs_order_update(uuid,uuid,bigint,text,text,text,text,integer);

-- p_fields: status, customer_name, summary, fulfillment, amount_cents, items,
-- scheduled_date, scheduled_slot, delivery_address, delivery_fee_cents,
-- payment_method, payment_status, notes, cancel_reason. Validated by the
-- server (src/aglabs/orders/write.ts) and by the column checks.
CREATE FUNCTION public.aglabs_order_create(
  p_account_id uuid, p_conversation_id uuid, p_contact_id uuid, p_fields jsonb,
  p_agent_closed boolean, p_actor uuid
) RETURNS TABLE (id uuid, reference text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_number integer;
  v_contact uuid := p_contact_id;
  v_now timestamptz := statement_timestamp();
  v_status text := COALESCE(p_fields->>'status', 'recebido');
  v_amount integer := (p_fields->>'amount_cents')::integer;
  v_id uuid;
  v_reference text;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_conversation_id IS NOT NULL THEN
    SELECT c.contact_id INTO v_contact FROM public.conversations c
    WHERE c.account_id = p_account_id AND c.id = p_conversation_id
      AND (p_contact_id IS NULL OR c.contact_id = p_contact_id);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Conversation unavailable for this account' USING ERRCODE = '23503';
    END IF;
  ELSIF v_contact IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.contacts ct WHERE ct.account_id = p_account_id AND ct.id = v_contact
  ) THEN
    RAISE EXCEPTION 'Contact unavailable for this account' USING ERRCODE = '23503';
  END IF;
  IF v_status IN ('concluido', 'cancelado') THEN
    RAISE EXCEPTION 'A new order starts in an open stage' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.aglabs_order_counters AS c (account_id, last_number)
  VALUES (p_account_id, 1)
  ON CONFLICT (account_id) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO v_number;

  INSERT INTO public.aglabs_order_snapshots AS o (
    account_id, reference, source_revision, conversation_id, contact_id, status, customer_name, summary,
    fulfillment, amount_cents, currency, agent_closed, placed_at, source_updated_at, origin,
    items, scheduled_date, scheduled_slot, delivery_address, delivery_fee_cents,
    payment_method, payment_status, notes
  ) VALUES (
    p_account_id, 'P-' || lpad(v_number::text, 4, '0'), 1, p_conversation_id, v_contact, v_status,
    p_fields->>'customer_name', p_fields->>'summary', p_fields->>'fulfillment', v_amount,
    CASE WHEN v_amount IS NULL THEN NULL ELSE 'BRL' END,
    p_agent_closed, v_now, v_now, 'crm',
    NULLIF(p_fields->'items', 'null'::jsonb), (p_fields->>'scheduled_date')::date, p_fields->>'scheduled_slot',
    p_fields->>'delivery_address', (p_fields->>'delivery_fee_cents')::integer,
    p_fields->>'payment_method', p_fields->>'payment_status', p_fields->>'notes'
  )
  RETURNING o.id, o.reference INTO v_id, v_reference;

  INSERT INTO public.aglabs_order_events (account_id, order_id, kind, status, actor_user_id, by_agent)
  VALUES (p_account_id, v_id, 'created', v_status, p_actor, p_agent_closed);

  RETURN QUERY SELECT v_id, v_reference;
END;
$$;

CREATE FUNCTION public.aglabs_order_update(
  p_account_id uuid, p_order_id uuid, p_expected_revision bigint, p_fields jsonb, p_actor uuid
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_row public.aglabs_order_snapshots%ROWTYPE;
  v_new public.aglabs_order_snapshots%ROWTYPE;
  v_now timestamptz := statement_timestamp();
  v_status text := p_fields->>'status';
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.aglabs_order_snapshots
  WHERE account_id = p_account_id AND id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_row.origin <> 'crm' THEN RETURN 'external'; END IF;
  IF v_row.source_revision <> p_expected_revision THEN RETURN 'stale'; END IF;

  UPDATE public.aglabs_order_snapshots SET
    source_revision = v_row.source_revision + 1,
    status = v_status,
    customer_name = p_fields->>'customer_name',
    summary = p_fields->>'summary',
    fulfillment = p_fields->>'fulfillment',
    amount_cents = (p_fields->>'amount_cents')::integer,
    currency = CASE WHEN p_fields->>'amount_cents' IS NULL THEN NULL ELSE 'BRL' END,
    items = NULLIF(p_fields->'items', 'null'::jsonb),
    scheduled_date = (p_fields->>'scheduled_date')::date,
    scheduled_slot = p_fields->>'scheduled_slot',
    delivery_address = p_fields->>'delivery_address',
    delivery_fee_cents = (p_fields->>'delivery_fee_cents')::integer,
    payment_method = p_fields->>'payment_method',
    payment_status = p_fields->>'payment_status',
    notes = p_fields->>'notes',
    cancel_reason = CASE WHEN v_status = 'cancelado' THEN p_fields->>'cancel_reason' END,
    finalized_at = CASE
      WHEN v_status NOT IN ('concluido', 'cancelado') THEN NULL
      WHEN v_row.status = v_status THEN v_row.finalized_at
      ELSE v_now END,
    source_updated_at = GREATEST(v_row.source_updated_at, v_now)
  WHERE account_id = p_account_id AND id = p_order_id
  RETURNING * INTO v_new;

  IF v_new.status IS DISTINCT FROM v_row.status THEN
    INSERT INTO public.aglabs_order_events (account_id, order_id, kind, status, actor_user_id)
    VALUES (p_account_id, p_order_id, 'status', v_new.status, p_actor);
  END IF;
  IF (v_new.customer_name, v_new.summary, v_new.fulfillment, v_new.amount_cents, v_new.items,
      v_new.scheduled_date, v_new.scheduled_slot, v_new.delivery_address, v_new.delivery_fee_cents,
      v_new.payment_method, v_new.payment_status, v_new.notes)
    IS DISTINCT FROM
     (v_row.customer_name, v_row.summary, v_row.fulfillment, v_row.amount_cents, v_row.items,
      v_row.scheduled_date, v_row.scheduled_slot, v_row.delivery_address, v_row.delivery_fee_cents,
      v_row.payment_method, v_row.payment_status, v_row.notes) THEN
    INSERT INTO public.aglabs_order_events (account_id, order_id, kind, status, actor_user_id)
    VALUES (p_account_id, p_order_id, 'edited', v_new.status, p_actor);
  END IF;
  RETURN 'updated';
END;
$$;

-- A change asked for an open native order. p_proposed holds only the data
-- the server accepts to apply on approval (fulfillment, scheduled_date,
-- scheduled_slot, delivery_address, notes); anything else stays in the
-- description for the team.
CREATE FUNCTION public.aglabs_order_request_change(
  p_account_id uuid, p_order_id uuid, p_description text, p_proposed jsonb, p_requested_by text
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_row public.aglabs_order_snapshots%ROWTYPE;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_row FROM public.aglabs_order_snapshots
  WHERE account_id = p_account_id AND id = p_order_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_row.origin <> 'crm' THEN RETURN 'external'; END IF;
  IF v_row.status IN ('concluido', 'cancelado') THEN RETURN 'closed'; END IF;

  UPDATE public.aglabs_order_changes SET status = 'superseded', decided_at = statement_timestamp()
  WHERE account_id = p_account_id AND order_id = p_order_id AND status = 'pending';
  INSERT INTO public.aglabs_order_changes (account_id, order_id, description, proposed, requested_by)
  VALUES (p_account_id, p_order_id, p_description,
    NULLIF(NULLIF(p_proposed, 'null'::jsonb), '{}'::jsonb), p_requested_by);
  INSERT INTO public.aglabs_order_events (account_id, order_id, kind, status, by_agent)
  VALUES (p_account_id, p_order_id, 'change_requested', v_row.status, p_requested_by = 'agent');
  RETURN 'requested';
END;
$$;

CREATE FUNCTION public.aglabs_order_decide_change(
  p_account_id uuid, p_change_id uuid, p_approve boolean, p_actor uuid
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_change public.aglabs_order_changes%ROWTYPE;
  v_row public.aglabs_order_snapshots%ROWTYPE;
  v_p jsonb;
  v_now timestamptz := statement_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO v_change FROM public.aglabs_order_changes
  WHERE account_id = p_account_id AND id = p_change_id FOR UPDATE;
  IF NOT FOUND THEN RETURN 'not_found'; END IF;
  IF v_change.status <> 'pending' THEN RETURN 'decided'; END IF;
  SELECT * INTO v_row FROM public.aglabs_order_snapshots
  WHERE account_id = p_account_id AND id = v_change.order_id FOR UPDATE;
  IF p_approve AND v_row.status IN ('concluido', 'cancelado') THEN RETURN 'closed'; END IF;

  v_p := COALESCE(v_change.proposed, '{}'::jsonb);
  IF p_approve AND v_p <> '{}'::jsonb THEN
    UPDATE public.aglabs_order_snapshots SET
      source_revision = v_row.source_revision + 1,
      fulfillment = CASE WHEN v_p ? 'fulfillment' THEN v_p->>'fulfillment' ELSE v_row.fulfillment END,
      scheduled_date = CASE WHEN v_p ? 'scheduled_date' THEN (v_p->>'scheduled_date')::date ELSE v_row.scheduled_date END,
      scheduled_slot = CASE WHEN v_p ? 'scheduled_slot' THEN v_p->>'scheduled_slot' ELSE v_row.scheduled_slot END,
      delivery_address = CASE WHEN v_p ? 'delivery_address' THEN v_p->>'delivery_address' ELSE v_row.delivery_address END,
      notes = CASE WHEN v_p ? 'notes' THEN v_p->>'notes' ELSE v_row.notes END,
      source_updated_at = GREATEST(v_row.source_updated_at, v_now)
    WHERE account_id = p_account_id AND id = v_row.id;
  END IF;

  UPDATE public.aglabs_order_changes SET
    status = CASE WHEN p_approve THEN 'approved' ELSE 'declined' END,
    decided_at = v_now, decided_by = p_actor
  WHERE id = v_change.id;
  INSERT INTO public.aglabs_order_events (account_id, order_id, kind, status, actor_user_id)
  VALUES (p_account_id, v_row.id, CASE WHEN p_approve THEN 'change_approved' ELSE 'change_declined' END,
    v_row.status, p_actor);
  RETURN CASE WHEN p_approve THEN 'approved' ELSE 'declined' END;
END;
$$;

REVOKE ALL ON FUNCTION
  public.aglabs_order_create(uuid,uuid,uuid,jsonb,boolean,uuid),
  public.aglabs_order_update(uuid,uuid,bigint,jsonb,uuid),
  public.aglabs_order_request_change(uuid,uuid,text,jsonb,text),
  public.aglabs_order_decide_change(uuid,uuid,boolean,uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.aglabs_order_create(uuid,uuid,uuid,jsonb,boolean,uuid),
  public.aglabs_order_update(uuid,uuid,bigint,jsonb,uuid),
  public.aglabs_order_request_change(uuid,uuid,text,jsonb,text),
  public.aglabs_order_decide_change(uuid,uuid,boolean,uuid)
  TO service_role;
