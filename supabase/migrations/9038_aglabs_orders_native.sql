-- AG LABS: Pedidos nativo. O Tom CRM passa a ser também a fonte dos pedidos
-- de uma empresa, sem depender de um sistema externo: a equipe registra e
-- avança pedidos no painel e o atendente da AG LABS (Bia, Jasmim…) registra
-- pelo servidor MCP. A projeção externa (9025) continua valendo para quem
-- integrar um sistema próprio; as duas origens não se misturam:
--   - origin = 'crm' só muda por aglabs_order_create/aglabs_order_update;
--   - origin = 'external' só muda por aglabs_apply_order_snapshot.
-- Referências nativas são P-0001, P-0002… por empresa.
-- Gravação só pelo servidor (service_role), depois de validar sessão/papel
-- (painel) ou a chave do agente (MCP). A leitura segue a RLS de 9025.
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.aglabs_order_snapshots
  ADD COLUMN origin text NOT NULL DEFAULT 'external' CHECK (origin IN ('external', 'crm')),
  -- Cliente do pedido nativo (da conversa ou do chat de teste do atendente):
  -- o atendente consulta "os pedidos deste cliente" mesmo sem conversa.
  ADD COLUMN contact_id uuid REFERENCES public.contacts(id) ON DELETE SET NULL;
CREATE INDEX aglabs_orders_contact_idx
  ON public.aglabs_order_snapshots (account_id, contact_id, placed_at DESC)
  WHERE contact_id IS NOT NULL;

CREATE TABLE public.aglabs_order_counters (
  account_id uuid PRIMARY KEY REFERENCES public.accounts(id) ON DELETE CASCADE,
  last_number integer NOT NULL CHECK (last_number BETWEEN 0 AND 99999999)
);
ALTER TABLE public.aglabs_order_counters ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.aglabs_order_counters FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.aglabs_order_counters TO service_role;

-- Novo tipo de aviso: pedido registrado pelo atendente.
ALTER TABLE public.notifications
  DROP CONSTRAINT IF EXISTS notifications_type_check,
  DROP CONSTRAINT IF EXISTS notifications_handoff_payload_check,
  ADD CONSTRAINT notifications_type_check
    CHECK (type IN ('conversation_assigned', 'ai_handoff', 'agent_handoff_requested', 'order_created')),
  ADD CONSTRAINT notifications_handoff_payload_check CHECK (
    (type = 'agent_handoff_requested' AND handoff_event_id IS NOT NULL AND conversation_id IS NOT NULL)
    OR (type IN ('conversation_assigned', 'ai_handoff', 'order_created') AND handoff_event_id IS NULL)
  );

CREATE FUNCTION public.aglabs_order_create(
  p_account_id uuid, p_conversation_id uuid, p_contact_id uuid, p_customer_name text, p_summary text,
  p_fulfillment text, p_amount_cents integer, p_status text, p_agent_closed boolean
) RETURNS TABLE (id uuid, reference text)
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_number integer;
  v_contact uuid := p_contact_id;
  v_now timestamptz := statement_timestamp();
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_conversation_id IS NOT NULL THEN
    -- The conversation names the customer; a different contact is refused.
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
  IF p_status IN ('concluido', 'cancelado') THEN
    RAISE EXCEPTION 'A new order starts in an open stage' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.aglabs_order_counters AS c (account_id, last_number)
  VALUES (p_account_id, 1)
  ON CONFLICT (account_id) DO UPDATE SET last_number = c.last_number + 1
  RETURNING c.last_number INTO v_number;

  RETURN QUERY
  INSERT INTO public.aglabs_order_snapshots AS o (
    account_id, reference, source_revision, conversation_id, contact_id, status, customer_name, summary,
    fulfillment, amount_cents, currency, agent_closed, placed_at, source_updated_at, origin
  ) VALUES (
    p_account_id, 'P-' || lpad(v_number::text, 4, '0'), 1, p_conversation_id, v_contact, p_status,
    p_customer_name, p_summary, p_fulfillment, p_amount_cents,
    CASE WHEN p_amount_cents IS NULL THEN NULL ELSE 'BRL' END,
    p_agent_closed, v_now, v_now, 'crm'
  )
  RETURNING o.id, o.reference;
END;
$$;

-- Muda etapa e dados de um pedido nativo. p_expected_revision evita que duas
-- pessoas sobrescrevam uma à outra: 'stale' pede para recarregar.
CREATE FUNCTION public.aglabs_order_update(
  p_account_id uuid, p_order_id uuid, p_expected_revision bigint, p_status text,
  p_customer_name text, p_summary text, p_fulfillment text, p_amount_cents integer
) RETURNS text
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_row public.aglabs_order_snapshots%ROWTYPE;
  v_now timestamptz := statement_timestamp();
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
    status = p_status,
    customer_name = p_customer_name,
    summary = p_summary,
    fulfillment = p_fulfillment,
    amount_cents = p_amount_cents,
    currency = CASE WHEN p_amount_cents IS NULL THEN NULL ELSE 'BRL' END,
    finalized_at = CASE
      WHEN p_status NOT IN ('concluido', 'cancelado') THEN NULL
      WHEN v_row.status = p_status THEN v_row.finalized_at
      ELSE v_now END,
    source_updated_at = GREATEST(v_row.source_updated_at, v_now)
  WHERE account_id = p_account_id AND id = p_order_id;
  RETURN 'updated';
END;
$$;

-- A projeção externa não sobrescreve pedidos nativos.
CREATE OR REPLACE FUNCTION public.aglabs_apply_order_snapshot(
  p_account_id uuid, p_reference text, p_source_revision bigint, p_conversation_id uuid,
  p_status text, p_customer_name text, p_summary text, p_fulfillment text,
  p_amount_cents integer, p_currency text, p_agent_closed boolean,
  p_placed_at timestamptz, p_source_updated_at timestamptz, p_finalized_at timestamptz DEFAULT NULL
) RETURNS boolean
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.aglabs_account_modules
    WHERE account_id = p_account_id AND module_key = 'orders') THEN
    RAISE EXCEPTION 'Orders module unavailable' USING ERRCODE = '42501';
  END IF;
  IF p_conversation_id IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM public.conversations c
    JOIN public.contacts ct ON ct.id = c.contact_id AND ct.account_id = c.account_id
    WHERE c.account_id = p_account_id AND c.id = p_conversation_id
  ) THEN
    RAISE EXCEPTION 'Conversation unavailable for this account' USING ERRCODE = '23503';
  END IF;
  IF p_source_updated_at > statement_timestamp() + interval '5 minutes' THEN
    RAISE EXCEPTION 'Order source timestamp is in the future' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.aglabs_order_snapshots AS old (
    account_id, reference, source_revision, conversation_id, status, customer_name,
    summary, fulfillment, amount_cents, currency, agent_closed, placed_at, source_updated_at, finalized_at
  ) VALUES (
    p_account_id, p_reference, p_source_revision, p_conversation_id, p_status, p_customer_name,
    p_summary, p_fulfillment, p_amount_cents, p_currency, p_agent_closed, p_placed_at, p_source_updated_at, p_finalized_at
  )
  ON CONFLICT (account_id, reference) DO UPDATE SET
    source_revision = EXCLUDED.source_revision,
    conversation_id = EXCLUDED.conversation_id,
    status = EXCLUDED.status,
    customer_name = EXCLUDED.customer_name,
    summary = EXCLUDED.summary,
    fulfillment = EXCLUDED.fulfillment,
    amount_cents = EXCLUDED.amount_cents,
    currency = EXCLUDED.currency,
    agent_closed = EXCLUDED.agent_closed,
    finalized_at = EXCLUDED.finalized_at,
    source_updated_at = GREATEST(old.source_updated_at, EXCLUDED.source_updated_at)
  WHERE old.source_revision < EXCLUDED.source_revision AND old.origin = 'external';
  RETURN FOUND;
END;
$$;

REVOKE ALL ON FUNCTION
  public.aglabs_order_create(uuid,uuid,uuid,text,text,text,integer,text,boolean),
  public.aglabs_order_update(uuid,uuid,bigint,text,text,text,text,integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.aglabs_order_create(uuid,uuid,uuid,text,text,text,integer,text,boolean),
  public.aglabs_order_update(uuid,uuid,bigint,text,text,text,text,integer)
  TO service_role;
