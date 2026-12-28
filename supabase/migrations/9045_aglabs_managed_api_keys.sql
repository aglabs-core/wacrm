-- AG LABS: upstream migration 073 only accepts an API key created by an
-- owner or admin of the account. The keys of a company's managed assistants
-- (scopes aglabs:attendant and aglabs:team) are issued by AG LABS on the
-- server, with no person behind them, so they do not stop working when the
-- provisional owner of a new company leaves. Accept those, and only those:
-- service role, no maker, and nothing but aglabs scopes. Every other key
-- keeps upstream's rule.
CREATE OR REPLACE FUNCTION public.require_api_key_maker()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.created_by IS NULL
     AND (SELECT auth.role()) = 'service_role'
     AND cardinality(NEW.scopes) > 0
     AND NEW.scopes <@ ARRAY['aglabs:attendant', 'aglabs:team']::text[]
  THEN
    RETURN NEW;
  END IF;

  IF (SELECT auth.role()) = 'authenticated'
     AND NEW.created_by IS DISTINCT FROM (SELECT auth.uid())
  THEN
    RAISE EXCEPTION 'an API key can only be created in your own name'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  PERFORM 1
  FROM public.profiles
  WHERE user_id = NEW.created_by
    AND account_id = NEW.account_id
    AND account_role IN ('owner', 'admin')
  FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an API key must be created by an owner or admin of the account'
      USING ERRCODE = 'insufficient_privilege';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.require_api_key_maker() FROM PUBLIC, anon, authenticated;
