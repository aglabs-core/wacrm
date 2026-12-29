-- AG LABS: an appointment that came from Google has only a title. When that
-- title is the full name of exactly one contact of the company, link them, so
-- the reminder button and the attendant work. Two contacts with the name, or a
-- single word, are left for a person to choose.
-- contact_auto_linked_at: linked once. If someone changes or clears the
-- contact afterwards, their choice stays.
ALTER TABLE public.aglabs_agenda_reservations
  ADD COLUMN IF NOT EXISTS contact_auto_linked_at TIMESTAMPTZ;

CREATE OR REPLACE FUNCTION public.aglabs_name_key(p_name TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT btrim(regexp_replace(
    translate(lower(coalesce(p_name, '')), 'áàâãäéèêëíìîïóòôõöúùûüçñ', 'aaaaaeeeeiiiiooooouuuucn'),
    '\s+', ' ', 'g'))
$$;

CREATE OR REPLACE FUNCTION public.aglabs_agenda_link_contacts(p_account_id UUID)
RETURNS INTEGER
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH open_rows AS (
    SELECT r.id, public.aglabs_name_key(r.title) AS k
      FROM public.aglabs_agenda_reservations r
     WHERE r.account_id = p_account_id
       AND r.source = 'google'
       AND r.kind = 'booking'
       AND r.contact_id IS NULL
       AND r.contact_auto_linked_at IS NULL
       AND r.cancelled_at IS NULL
       AND r.ends_at > now()
  ), named AS (
    SELECT public.aglabs_name_key(c.name) AS k, (array_agg(c.id))[1] AS contact_id
      FROM public.contacts c
     WHERE c.account_id = p_account_id
       AND public.aglabs_name_key(c.name) IN (SELECT o.k FROM open_rows o WHERE o.k LIKE '% %')
     GROUP BY 1
    HAVING count(*) = 1
  ), linked AS (
    UPDATE public.aglabs_agenda_reservations r
       SET contact_id = n.contact_id, contact_auto_linked_at = now()
      FROM open_rows o JOIN named n ON n.k = o.k
     WHERE r.id = o.id AND r.contact_id IS NULL
    RETURNING r.id
  )
  SELECT count(*)::integer FROM linked
$$;

REVOKE ALL ON FUNCTION public.aglabs_agenda_link_contacts(UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.aglabs_agenda_link_contacts(UUID) TO service_role;
REVOKE ALL ON FUNCTION public.aglabs_name_key(TEXT) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.aglabs_name_key(TEXT) TO service_role;
