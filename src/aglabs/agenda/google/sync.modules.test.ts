import { createClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runGoogleSync } from './sync';

afterEach(() => vi.unstubAllEnvs());

function fixture(failGrants = false) {
  const transport = vi.fn(async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    if (url.pathname.endsWith('/aglabs_account_modules')) {
      if (failGrants)
        return Response.json(
          { code: '08006', message: 'fixture failure' },
          { status: 500 }
        );
      return Response.json([]); // Company grant was revoked.
    }
    return Response.json([
      {
        account_id: '11111111-1111-4111-8111-111111111111',
        professional_id: '22222222-2222-4222-8222-222222222222',
        status: 'active',
        calendar_id: 'fixture',
        refresh_token: 'must-not-be-decrypted',
        access_token: null,
        access_token_expires_at: null,
        sync_token: null,
      },
    ]);
  });
  const db = createClient('http://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: transport },
  });
  return { db, transport, google: vi.fn<typeof fetch>() };
}

describe('concessão de Agenda na sincronização sem sessão', () => {
  it('não consulta o banco nem o Google com o interruptor desligado', async () => {
    vi.stubEnv('TOMCRM_AGENDA_ENABLED', '0');
    const f = fixture();
    expect(await runGoogleSync(f.db, undefined, f.google)).toEqual({
      synced: 0,
      failed: 0,
    });
    expect(f.transport).not.toHaveBeenCalled();
    expect(f.google).not.toHaveBeenCalled();
  });

  it('não usa uma conexão armazenada depois de revogar o módulo da empresa', async () => {
    vi.stubEnv('TOMCRM_AGENDA_ENABLED', '1');
    const f = fixture();
    expect(await runGoogleSync(f.db, undefined, f.google)).toEqual({
      synced: 0,
      failed: 0,
    });
    expect(f.google).not.toHaveBeenCalled();
  });

  it('uma falha ao ler as concessões impede a sincronização', async () => {
    vi.stubEnv('TOMCRM_AGENDA_ENABLED', '1');
    const f = fixture(true);
    await expect(
      runGoogleSync(f.db, undefined, f.google)
    ).rejects.toMatchObject({ code: '08006' });
    expect(f.google).not.toHaveBeenCalled();
  });
});
