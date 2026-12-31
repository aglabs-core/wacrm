-- Keep the minimum four-digit display without truncating larger counters.
-- 9038/9040 use lpad(..., 4), which turns 10000 into 1000 and can collide
-- with an existing order. Preserve the applied migrations and all RPC grants.
SET LOCAL lock_timeout = '5s';

CREATE OR REPLACE FUNCTION public.aglabs_order_create(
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
    p_account_id, 'P-' || lpad(v_number::text, greatest(4, length(v_number::text)), '0'), 1, p_conversation_id, v_contact, v_status,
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
