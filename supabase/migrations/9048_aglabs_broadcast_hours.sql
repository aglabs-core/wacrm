-- AG LABS: campaigns on WhatsApp by QR Code go out only during the day.
-- Hours are Brasília time: from start (inclusive) to end (exclusive).
-- Edited by admins next to the pacing (9002/9039); row access is still the
-- whatsapp_config policies.
ALTER TABLE public.whatsapp_config
  ADD COLUMN IF NOT EXISTS aglabs_broadcast_start_hour INTEGER NOT NULL DEFAULT 8,
  ADD COLUMN IF NOT EXISTS aglabs_broadcast_end_hour INTEGER NOT NULL DEFAULT 20;

ALTER TABLE public.whatsapp_config DROP CONSTRAINT IF EXISTS whatsapp_config_aglabs_broadcast_hours_check;
ALTER TABLE public.whatsapp_config ADD CONSTRAINT whatsapp_config_aglabs_broadcast_hours_check
  CHECK (aglabs_broadcast_start_hour >= 0
    AND aglabs_broadcast_end_hour <= 24
    AND aglabs_broadcast_start_hour < aglabs_broadcast_end_hour);

GRANT SELECT (aglabs_broadcast_start_hour, aglabs_broadcast_end_hour)
  ON public.whatsapp_config TO authenticated;
GRANT UPDATE (aglabs_broadcast_start_hour, aglabs_broadcast_end_hour)
  ON public.whatsapp_config TO authenticated;
