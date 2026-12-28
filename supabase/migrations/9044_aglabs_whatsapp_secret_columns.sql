-- AG LABS: upstream migration 074 hides stored secrets from the authenticated
-- role. It revokes table-wide SELECT on whatsapp_config and grants back only
-- upstream's non-secret columns, so the columns AG LABS added in 9001/9002
-- would become unreadable in the browser (provider hook, broadcast pacing
-- form, Assistente snapshot). Grant them back, except the Evolution webhook
-- secret, which stays server-only like access_token.
GRANT SELECT (
  provider,
  evolution_instance,
  aglabs_broadcast_min_delay_s,
  aglabs_broadcast_max_delay_s,
  aglabs_broadcast_daily_limit
) ON public.whatsapp_config TO authenticated;

-- Assert the outcome.
DO $$
BEGIN
  IF has_column_privilege('authenticated', 'public.whatsapp_config', 'evolution_webhook_secret', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated can read whatsapp_config.evolution_webhook_secret';
  END IF;
  IF NOT has_column_privilege('authenticated', 'public.whatsapp_config', 'provider', 'SELECT')
     OR NOT has_column_privilege('authenticated', 'public.whatsapp_config', 'aglabs_broadcast_daily_limit', 'SELECT') THEN
    RAISE EXCEPTION 'authenticated lost read access to the AG LABS whatsapp_config settings';
  END IF;
END
$$;
