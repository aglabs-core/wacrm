-- AG LABS: a Brazilian mobile saved with and without the leading 9 is the
-- same WhatsApp. The app already matches both spellings; this makes the
-- database refuse the second contact on every path (import, form, API,
-- webhook), as migration 022 does for equal digits.
-- Mirrors src/lib/whatsapp/br-mobile.ts. Fails if such pairs still exist:
-- merge them first.
CREATE OR REPLACE FUNCTION public.aglabs_phone_key(p_digits TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_digits ~ '^55[1-9][1-9]9[6-9][0-9]{7}$'
      THEN left(p_digits, 4) || right(p_digits, 8)
    ELSE p_digits
  END
$$;

CREATE UNIQUE INDEX IF NOT EXISTS aglabs_contacts_account_phone_key
  ON public.contacts (account_id, public.aglabs_phone_key(phone_normalized))
  WHERE phone_normalized <> '';
