import { it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createHmac } from 'node:crypto';
import { reserve, aiAllowed, contract, ledger, endOfCycle } from './ledger';
import {
  manage,
  signed,
  safeCheckout,
  saveSubscription,
  sync,
} from './provider';
beforeEach(() => {
  vi.stubEnv('TOM_BILLING_DB', ':memory:');
  vi.stubEnv('TOM_MP_APP_ID', '123');
  vi.stubEnv('TOM_MP_SECRET', 'fake');
  vi.stubEnv('TOM_MP_TOKEN', 'fake');
  ledger().exec('DELETE FROM charges;DELETE FROM contracts');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});
it.each(['LEGACY', 'CUSTOM', 'RAG', 'INTERNAL'])(
  'keeps %s out of billing',
  async (mode) => {
    vi.stubEnv('TOM_BILLING_' + mode, 'one,two');
    const fetch = vi.fn();
    vi.stubGlobal('fetch', fetch);
    expect(aiAllowed('two')).toBe(true);
    expect(aiAllowed('three')).toBe(false);
    await expect(
      manage('one', 'user@example.org', 'subscribe')
    ).rejects.toThrow();
    expect(fetch).not.toHaveBeenCalled();
  }
);
it('binds signature to resource, timestamp and request', () => {
  const check = (ts: number, id: string) => {
    const v = createHmac('sha256', 'fake')
      .update('id:abc;request-id:r;ts:' + ts + ';')
      .digest('hex');
    return signed(
      new Request('https://example.org', {
        headers: {
          'x-request-id': 'r',
          'x-signature': 'ts=' + ts + ',v1=' + v,
        },
      }),
      id
    );
  };
  expect(check(Date.now(), 'ABC')).toBe(true);
  expect(check(Date.now(), 'other')).toBe(false);
  expect(check(Date.now() - 400000, 'abc')).toBe(false);
});
it('limits checkout and clamps month end', () => {
  expect(() =>
    safeCheckout(
      'https://www.mercadopago.com.br.example.org/subscriptions/checkout'
    )
  ).toThrow();
  expect(endOfCycle(Date.UTC(2028, 0, 31))).toBe(Date.UTC(2028, 1, 29));
});
it('requires verified payment, preserves paid time after cancellation and handles refunds', async () => {
  const row = reserve('one');
  expect(reserve('one').ref).toBe(row.ref);
  const s = {
    id: 'abc',
    external_reference: row.ref,
    status: 'authorized',
    last_modified: new Date().toISOString(),
    auto_recurring: {
      currency_id: 'BRL',
      frequency_type: 'months',
      frequency: 1,
      transaction_amount: 149,
    },
  };
  expect(() => saveSubscription({ ...s, application_id: 999 })).toThrow();
  saveSubscription(s);
  expect(aiAllowed('one')).toBe(false);
  const p = {
    id: 9,
    live_mode: true,
    currency_id: 'BRL',
    transaction_amount: 99,
    date_last_updated: s.last_modified,
    date_approved: s.last_modified,
    status: 'approved',
  };
  vi.stubGlobal('fetch', async (url: string) =>
    Response.json(url.includes('preapproval/') ? s : p)
  );
  const pay = () =>
    sync('abc', { preapproval_id: 'abc', id: 7, payment: { id: 9 } });
  await expect(pay()).rejects.toThrow();
  p.transaction_amount = 149;
  await pay();
  await pay();
  expect(aiAllowed('one')).toBe(true);
  expect(aiAllowed('two')).toBe(false);
  s.status = 'cancelled';
  await pay();
  expect(contract('one')).toBeUndefined();
  expect(aiAllowed('one')).toBe(true);
  p.status = 'refunded';
  await pay();
  p.status = 'approved';
  await pay();
  expect(aiAllowed('one')).toBe(false);
});

it('refreshes without a webhook using the supported invoice page size', async () => {
  const row = reserve('two');
  const now = new Date().toISOString();
  const s = {
    id: 'second',
    external_reference: row.ref,
    status: 'authorized',
    last_modified: now,
    auto_recurring: {
      currency_id: 'BRL',
      frequency_type: 'months',
      frequency: 1,
      transaction_amount: 149,
    },
  };
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('/preapproval/')) return Response.json(s);
    if (url.includes('/authorized_payments/')) {
      const query = new URL(url).searchParams;
      expect(query.get('limit')).toBe('10');
      expect(query.get('preapproval_id')).toBe(s.id);
      return Response.json({
        results: [{ preapproval_id: s.id, id: 80, payment: { id: 91 } }],
      });
    }
    return Response.json({
      id: 91,
      live_mode: true,
      currency_id: 'BRL',
      transaction_amount: 149,
      date_last_updated: now,
      date_approved: now,
      status: 'approved',
    });
  });
  await sync(s.id);
  expect(aiAllowed('two')).toBe(true);
});
