import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { GET, POST } from './route';
import { POST as webhook } from './webhook/route';
import { createHmac } from 'node:crypto';
import { ledger, aiAllowed } from '@/aglabs/billing/ledger';
import { requireRole } from '@/lib/auth/account';
vi.mock('@/lib/auth/account', () => ({
  requireRole: vi.fn(),
  toErrorResponse: () => new Response(null, { status: 403 }),
}));
const origin = 'https://crm.aglabs.ia.br';
const checkout =
  'https://www.mercadopago.com.br/subscriptions/checkout?preapproval_id=abc';
const user = {
  id: 'uid',
  email: 'owner@example.org',
  email_confirmed_at: 'yes',
  user_metadata: { full_name: 'Test', checkout_company: 'Shop' },
};
function session(who = user) {
  const ctx = {
    userId: 'uid',
    accountId: 'one',
    role: 'owner',
    account: { name: 'Test' },
    supabase: { auth: { getUser: async () => ({ data: { user: who } }) } },
  };
  vi.mocked(requireRole).mockResolvedValue(
    ctx as unknown as Awaited<ReturnType<typeof requireRole>>
  );
}
function act(action = 'subscribe', accountId = 'one', company = '') {
  return POST(
    new Request(origin + '/api/aglabs/billing', {
      method: 'POST',
      headers: { origin, 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, accountId, company }),
    })
  );
}
beforeEach(() => {
  vi.stubEnv('TOM_BILLING_DB', ':memory:');
  vi.stubEnv('TOM_MP_APP_ID', '123');
  vi.stubEnv('TOM_MP_SECRET', 'fake');
  vi.stubEnv('TOM_MP_TOKEN', 'fake');
  ledger().exec('DELETE FROM charges;DELETE FROM contracts');
  session();
  vi.stubGlobal('fetch', vi.fn());
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it('blocks changed account, unrelated company, unconfirmed owner, internal and managed accounts', async () => {
  expect((await act('subscribe', 'other')).status).toBe(409);
  expect((await act('subscribe', 'one', 'other')).status).toBe(409);
  session({ ...user, email_confirmed_at: '' });
  expect((await act()).status).toBe(403);
  session();
  for (const mode of ['INTERNAL', 'CUSTOM']) {
    vi.stubEnv('TOM_BILLING_' + mode, 'one');
    expect((await act()).status).toBe(403);
    vi.stubEnv('TOM_BILLING_' + mode, '');
  }
  vi.mocked(requireRole).mockRejectedValueOnce(Error());
  expect((await act()).status).toBe(403);
  expect(requireRole).toHaveBeenLastCalledWith('owner');
  expect(fetch).not.toHaveBeenCalled();
});
it('reuses pending checkout, only activates on a verified invoice, keeps access after cancellation', async () => {
  const now = new Date().toISOString();
  const s = {
    id: 'abc',
    status: 'pending',
    init_point: checkout,
    external_reference: '',
    last_modified: now,
    application_id: 123,
    auto_recurring: {
      frequency: 1,
      frequency_type: 'months',
      currency_id: 'BRL',
      transaction_amount: 149,
    },
  };
  let created = 0;
  const invoice = { preapproval_id: s.id, id: '77', payment: { id: 91 } };
  vi.stubGlobal('fetch', async (url: string, options: RequestInit) => {
    if (options.method === 'POST') {
      const body = JSON.parse(String(options.body));
      expect(body.back_url).toEqual(origin + '/checkout?retorno=1');
      expect(body.auto_recurring).toEqual(s.auto_recurring);
      expect(body.payer_email).toEqual(user.email);
      s.external_reference = body.external_reference;
      created++;
    }
    if (options.method === 'PUT') s.status = 'cancelled';
    if (url.endsWith('/authorized_payments/77')) return Response.json(invoice);
    if (url.includes('/authorized_payments/search'))
      return Response.json({ results: [invoice] });
    if (url.endsWith('/v1/payments/91'))
      return Response.json({
        id: 91,
        live_mode: true,
        date_approved: now,
        date_last_updated: now,
        status: 'approved',
        transaction_amount: 149,
        currency_id: 'BRL',
      });
    return Response.json(s);
  });
  for (let i = 0; i < 2; i++)
    expect((await (await act()).json()).checkout).toBe(checkout);
  expect(created).toBe(1);
  expect(aiAllowed('one')).toBe(false);
  s.status = 'authorized';
  const ts = Date.now();
  const hash = createHmac('sha256', 'fake')
    .update('id:77;request-id:r;ts:' + ts + ';')
    .digest('hex');
  for (let i = 0; i < 2; i++)
    expect(
      (
        await webhook(
          new Request(origin + '/api/aglabs/billing/webhook?data.id=77', {
            method: 'POST',
            headers: {
              'x-request-id': 'r',
              'x-signature': 'ts=' + ts + ',v1=' + hash,
            },
            body: JSON.stringify({
              live_mode: true,
              type: 'subscription_authorized_payment',
              data: { id: '77' },
            }),
          })
        )
      ).status
    ).toBe(200);
  expect((await (await GET()).json()).active).toBe(true);
  expect(aiAllowed('one')).toBe(true);
  expect(aiAllowed('other')).toBe(false);
  expect((await act('cancel')).status).toBe(200);
  expect(aiAllowed('one')).toBe(true);
  await act();
  expect(created).toBe(1);
});
