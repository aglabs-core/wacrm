BEGIN;
CREATE EXTENSION IF NOT EXISTS pgtap WITH SCHEMA extensions;
SET LOCAL search_path = public, extensions;
SELECT plan(5);

INSERT INTO auth.users(id,email,raw_user_meta_data)
 VALUES('98000000-0000-4000-8000-000000000045','managed-keys@example.invalid','{}');
SELECT set_config('test.keys_account',account_id::text,true) FROM public.profiles
 WHERE user_id='98000000-0000-4000-8000-000000000045';

CREATE FUNCTION pg_temp.add_key(scopes text[]) RETURNS void LANGUAGE sql SECURITY INVOKER AS $$
 INSERT INTO public.api_keys(account_id,name,key_prefix,key_hash,scopes)
 VALUES(current_setting('test.keys_account')::uuid,'teste','wacrm_live_teste',gen_random_uuid()::text,scopes);
$$;

SELECT set_config('request.jwt.claims','{"role":"service_role"}',true);
SELECT lives_ok($$SELECT pg_temp.add_key(ARRAY['aglabs:attendant'])$$,'the server issues the attendant key');
SELECT lives_ok($$SELECT pg_temp.add_key(ARRAY['aglabs:team'])$$,'the server issues the team assistant key');
SELECT throws_ok($$SELECT pg_temp.add_key(ARRAY['aglabs:team','messages:send'])$$,'42501',NULL,'a makerless key cannot carry other scopes');
SELECT throws_ok($$SELECT pg_temp.add_key(ARRAY[]::text[])$$,'42501',NULL,'a makerless key needs an aglabs scope');
SELECT set_config('request.jwt.claims','{"role":"authenticated"}',true);
SELECT throws_ok($$SELECT pg_temp.add_key(ARRAY['aglabs:team'])$$,'42501',NULL,'a signed-in person cannot create a makerless key');

SELECT * FROM finish();
ROLLBACK;
