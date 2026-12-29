-- AG LABS: the reservations table is written column by column by the server
-- (9027/9029). 9049 added a column without its grant, so the contact link
-- was refused.
GRANT UPDATE (contact_auto_linked_at) ON public.aglabs_agenda_reservations TO service_role;

DO $$
BEGIN
  IF NOT has_column_privilege('service_role', 'public.aglabs_agenda_reservations', 'contact_auto_linked_at', 'UPDATE') THEN
    RAISE EXCEPTION 'service_role cannot record the contact link';
  END IF;
END
$$;
