import { createClient } from '@supabase/supabase-js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { decrypt, encrypt } from '@/lib/whatsapp/encryption';
import { accessToken, type Connection } from './sync';

afterEach(() => vi.unstubAllEnvs());

function fixture() {
  vi.stubEnv('GOOGLE_CALENDAR_CLIENT_ID', 'fixture-client');
  vi.stubEnv('GOOGLE_CALENDAR_CLIENT_SECRET', 'fixture-client-secret');
  const connection: Connection = {
    account_id: '11111111-1111-4111-8111-111111111111',
    professional_id: '22222222-2222-4222-8222-222222222222',
    status: 'active',
    calendar_id: 'old-calendar',
    refresh_token: encrypt('old-refresh'),
    access_token: encrypt('expired-access'),
    access_token_expires_at: '2020-01-01T00:00:00Z',
    sync_token: null,
  };
  let row = { ...connection };
  let failWrite = false;
  // Exercise the real Supabase query builder; the local transport implements
  // equality filters and PATCH responses rather than mocking method calls.
  const db = createClient('http://fixture.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      fetch: async (input, init) => {
        const url = new URL(String(input));
        const matches = [...url.searchParams]
          .filter(([, value]) => value.startsWith('eq.'))
          .every(
            ([key, value]) =>
              String(row[key as keyof Connection]) === value.slice(3)
          );
        if (init?.method === 'PATCH') {
          if (failWrite)
            return Response.json(
              { code: '08006', message: 'fixture write failure' },
              { status: 500 }
            );
          if (matches) row = { ...row, ...JSON.parse(String(init.body)) };
        }
        return Response.json(matches ? [row] : []);
      },
    },
  });
  let respond!: (response: Response) => void;
  let started!: () => void;
  const called = new Promise<void>((resolve) => {
    started = resolve;
  });
  const response = new Promise<Response>((resolve) => {
    respond = resolve;
  });
  const oauth: typeof fetch = async () => {
    started();
    return response;
  };
  const replace = () => {
    row = {
      ...row,
      calendar_id: 'new-calendar',
      refresh_token: encrypt('new-refresh'),
      access_token: encrypt('new-access'),
    };
  };
  return {
    db,
    connection,
    oauth,
    called,
    respond,
    replace,
    row: () => row,
    failWrite: () => {
      failWrite = true;
    },
  };
}

describe('renovação da conexão Google', () => {
  it('não sobrescreve a conta conectada enquanto uma renovação anterior aguardava resposta', async () => {
    const f = fixture();
    const pending = accessToken(f.db, f.connection, f.oauth);
    await f.called;
    f.replace();
    f.respond(
      Response.json({
        access_token: 'late-access',
        refresh_token: 'late-refresh',
        expires_in: 3600,
      })
    );
    const outcome = await Promise.allSettled([pending]);
    expect(decrypt(f.row().refresh_token)).toBe('new-refresh');
    expect(decrypt(f.row().access_token!)).toBe('new-access');
    expect(outcome[0].status).toBe('rejected');
  });

  it('uma renovação antiga recusada não desconecta a conta nova', async () => {
    const f = fixture();
    const pending = accessToken(f.db, f.connection, f.oauth);
    await f.called;
    f.replace();
    f.respond(Response.json({ error: 'invalid_grant' }, { status: 400 }));
    await expect(pending).rejects.toThrow();
    expect(f.row().status).toBe('active');
    expect(decrypt(f.row().access_token!)).toBe('new-access');
  });

  it('interrompe a sincronização se não conseguiu guardar o acesso renovado', async () => {
    const f = fixture();
    f.failWrite();
    const pending = accessToken(f.db, f.connection, f.oauth);
    await f.called;
    f.respond(Response.json({ access_token: 'renewed', expires_in: 3600 }));
    await expect(pending).rejects.toBeDefined();
  });

  it('guarda uma renovação válida da mesma conexão', async () => {
    const f = fixture();
    const pending = accessToken(f.db, f.connection, f.oauth);
    await f.called;
    f.respond(
      Response.json({
        access_token: 'renewed',
        refresh_token: 'rotated',
        expires_in: 3600,
      })
    );
    await expect(pending).resolves.toBe('renewed');
    expect(decrypt(f.row().refresh_token)).toBe('rotated');
    expect(decrypt(f.row().access_token!)).toBe('renewed');
  });
});
