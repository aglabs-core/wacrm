-- AG LABS 9051: safer campaigns on WhatsApp by QR Code.
-- On 29/12/2026 a campaign at the 9002 defaults (8-20 s, 200/day), mostly to
-- people who had never written to the company, got a number restricted.
--   * much lower pace, with limits the settings screen cannot exceed;
--   * a campaign stopped by the system says why (aglabs_pause_reason);
--   * whoever answers a campaign asking to stop gets a tag the queue respects.

ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_aglabs_broadcast_pacing_check;
ALTER TABLE public.whatsapp_config
  ALTER COLUMN aglabs_broadcast_min_delay_s SET DEFAULT 45,
  ALTER COLUMN aglabs_broadcast_max_delay_s SET DEFAULT 150,
  ALTER COLUMN aglabs_broadcast_daily_limit SET DEFAULT 40;
UPDATE public.whatsapp_config SET
  aglabs_broadcast_min_delay_s = GREATEST(aglabs_broadcast_min_delay_s, 45),
  aglabs_broadcast_max_delay_s = GREATEST(aglabs_broadcast_max_delay_s, 150),
  aglabs_broadcast_daily_limit = LEAST(aglabs_broadcast_daily_limit, 40);
ALTER TABLE public.whatsapp_config ADD CONSTRAINT whatsapp_config_aglabs_broadcast_pacing_check
  CHECK (aglabs_broadcast_min_delay_s >= 30
    AND aglabs_broadcast_max_delay_s >= aglabs_broadcast_min_delay_s + 30
    AND aglabs_broadcast_max_delay_s <= 600
    AND aglabs_broadcast_daily_limit BETWEEN 1 AND 100);

ALTER TABLE public.broadcasts ADD COLUMN IF NOT EXISTS aglabs_pause_reason TEXT;

CREATE OR REPLACE FUNCTION public.aglabs_campaign_opt_out() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_text TEXT := lower(btrim(COALESCE(NEW.content_text, ''), E' \t\n\r.!'));
  v_conv RECORD;
  v_tag UUID;
BEGIN
  IF NOT (v_text IN ('sair', 'parar', 'pare', 'stop', 'descadastrar')
          OR v_text ~ '^n[ãa]o quero (mais )?receber') THEN
    RETURN NULL;
  END IF;
  SELECT c.contact_id, c.account_id, c.user_id INTO v_conv
    FROM public.conversations c WHERE c.id = NEW.conversation_id;
  -- "Sair" only means this to someone who got a campaign.
  IF v_conv.contact_id IS NULL OR NOT EXISTS (
    SELECT 1 FROM public.broadcast_recipients r
    WHERE r.contact_id = v_conv.contact_id AND r.sent_at > now() - interval '60 days'
  ) THEN
    RETURN NULL;
  END IF;
  SELECT t.id INTO v_tag FROM public.tags t
    WHERE t.account_id = v_conv.account_id AND lower(t.name) = 'não enviar campanhas'
    ORDER BY t.created_at LIMIT 1;
  IF v_tag IS NULL THEN
    INSERT INTO public.tags (user_id, account_id, name, color)
      VALUES (v_conv.user_id, v_conv.account_id, 'Não enviar campanhas', '#ef4444')
      RETURNING id INTO v_tag;
  END IF;
  INSERT INTO public.contact_tags (contact_id, tag_id) VALUES (v_conv.contact_id, v_tag)
    ON CONFLICT (contact_id, tag_id) DO NOTHING;
  RETURN NULL;
EXCEPTION WHEN OTHERS THEN
  -- Never lose the customer's message because of the tag.
  RAISE WARNING 'aglabs_campaign_opt_out: %', SQLERRM;
  RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION public.aglabs_campaign_opt_out() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS aglabs_campaign_opt_out ON public.messages;
CREATE TRIGGER aglabs_campaign_opt_out AFTER INSERT ON public.messages
  FOR EACH ROW WHEN (NEW.sender_type = 'customer' AND NEW.content_text IS NOT NULL AND length(NEW.content_text) <= 80)
  EXECUTE FUNCTION public.aglabs_campaign_opt_out();
