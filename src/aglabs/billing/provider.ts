import { createHmac, timingSafeEqual } from 'node:crypto';
import {
  contract,
  existingAccount,
  endOfCycle,
  ledger,
  paidUntil,
  reserve,
  type Contract,
} from './ledger';

const resource = /^[a-zA-Z0-9_-]{1,100}$/;
export const price = 149;
export const origin = 'https://crm.aglabs.ia.br';
export function ready() {
  return Boolean(
    process.env.TOM_BILLING_DB &&
    process.env.TOM_MP_TOKEN &&
    process.env.TOM_MP_SECRET &&
    process.env.TOM_MP_APP_ID
  );
}
function verify(value: unknown): asserts value {
  if (!value) throw new Error('Unverified billing data');
}
export function signed(req: Request, id: string) {
  const secret = process.env.TOM_MP_SECRET;
  const request = req.headers.get('x-request-id');
  const parts = Object.fromEntries(
    (req.headers.get('x-signature') || '')
      .split(',')
      .map((p) => p.trim().split('='))
  );
  if (
    !secret ||
    !request ||
    !resource.test(id) ||
    !/^\d{10,13}$/.test(parts.ts) ||
    !/^[a-f0-9]{64}$/i.test(parts.v1)
  )
    return false;
  const time = Number(parts.ts) * (parts.ts.length === 10 ? 1000 : 1);
  if (Math.abs(Date.now() - time) > 300000) return false;
  const hash = createHmac('sha256', secret)
    .update(`id:${id.toLowerCase()};request-id:${request};ts:${parts.ts};`)
    .digest();
  return timingSafeEqual(hash, Buffer.from(parts.v1, 'hex'));
}

async function mp(path: string, method = 'GET', data?: unknown, key?: string) {
  verify(ready());
  const response = await fetch('https://api.mercadopago.com' + path, {
    method,
    cache: 'no-store',
    redirect: 'error',
    signal: AbortSignal.timeout(9000),
    headers: {
      Authorization: 'Bearer ' + process.env.TOM_MP_TOKEN,
      'Content-Type': 'application/json',
      ...(key ? { 'X-Idempotency-Key': key } : {}),
    },
    body: data ? JSON.stringify(data) : undefined,
  });
  if (!response.ok) throw new Error('Mercado Pago HTTP ' + response.status);
  return response.json();
}
export function safeCheckout(value: string) {
  const url = new URL(value);
  verify(
    url.origin === 'https://www.mercadopago.com.br' &&
      !url.username &&
      !url.password &&
      url.pathname.startsWith('/subscriptions/checkout')
  );
  return url.href;
}
type Subscription = {
  id: string;
  external_reference: string;
  application_id?: number;
  status: string;
  init_point?: string;
  last_modified: string;
  auto_recurring: {
    currency_id: string;
    frequency_type: string;
    frequency: number;
    transaction_amount: number;
  };
};
export function saveSubscription(s: Subscription) {
  if (!s.external_reference) return;
  const row = ledger()
    .prepare('SELECT * FROM contracts WHERE ref=?')
    .get(s.external_reference) as Contract | undefined;
  if (!row || existingAccount(row.account)) return;
  const a = s.auto_recurring;
  verify(
    resource.test(s.id) &&
      (!row.mp || s.id === row.mp) &&
      (!s.application_id ||
        String(s.application_id) === process.env.TOM_MP_APP_ID)
  );
  verify(
    a.currency_id === 'BRL' &&
      a.frequency_type === 'months' &&
      a.frequency === 1 &&
      a.transaction_amount === price
  );
  verify(
    ['pending', 'authorized', 'paused', 'cancelled'].includes(s.status) &&
      Number.isFinite(Date.parse(s.last_modified))
  );
  const url =
    s.status === 'pending' && s.init_point ? safeCheckout(s.init_point) : null;
  ledger()
    .prepare(
      `UPDATE contracts SET mp=?,status=?,modified=?,checkout=CASE WHEN ?='pending' THEN coalesce(?,checkout) ELSE NULL END
    WHERE ref=? AND modified<=? AND status!='cancelled' AND (mp IS NULL OR mp=?)`
    )
    .run(
      s.id,
      s.status,
      Date.parse(s.last_modified),
      s.status,
      url,
      row.ref,
      Date.parse(s.last_modified),
      s.id
    );
  return row;
}
type Invoice = {
  date_created?: string;
  id: string | number;
  preapproval_id: string;
  payment?: { id: string | number };
};
async function charge(invoice: Invoice, row: Contract) {
  if (!invoice.payment?.id) return;
  const id = String(invoice.payment.id);
  verify(row.mp === invoice.preapproval_id && resource.test(id));
  const p = await mp('/v1/payments/' + id);
  verify(
    String(p.id) === id &&
      p.live_mode === true &&
      p.currency_id === 'BRL' &&
      p.transaction_amount === price
  );
  const updated = Date.parse(p.date_last_updated);
  verify(Number.isFinite(updated));
  const status = p.transaction_amount_refunded > 0 ? 'refunded' : p.status;
  const expiry =
    status === 'approved' ? endOfCycle(Date.parse(p.date_approved)) : 0;
  verify(Number.isFinite(expiry));
  ledger()
    .prepare(
      `INSERT INTO charges(id,ref,status,updated,until_ms) VALUES(?,?,?,?,?)
    ON CONFLICT(id) DO UPDATE SET status=excluded.status,updated=excluded.updated,until_ms=excluded.until_ms
    WHERE charges.ref=excluded.ref AND charges.updated<=excluded.updated AND charges.status NOT IN ('refunded','charged_back')`
    )
    .run(id, row.ref, status, updated, expiry);
}
export async function sync(id: string, invoice?: Invoice) {
  verify(resource.test(id));
  const s: Subscription = await mp('/preapproval/' + id);
  verify(s.id === id);
  const row = saveSubscription(s);
  if (!row) return;
  if (invoice) await charge(invoice, { ...row, mp: id });
  else if (s.status !== 'pending') {
    const list = await mp(
      '/authorized_payments/search?preapproval_id=' + id + '&limit=10&sort=date_created:desc'
    );
    verify(Array.isArray(list.results));
    const invoices: Invoice[] = list.results;
    for (const item of invoices
      .filter((i) => i.payment?.id)
      .sort(
        (a, b) =>
          Date.parse(b.date_created || '') - Date.parse(a.date_created || '')
      )
      .slice(0, 4))
      await charge(item, { ...row, mp: id });
  }
  ledger()
    .prepare('UPDATE contracts SET synced=? WHERE ref=?')
    .run(Date.now(), row.ref);
}

export async function notify(topic: string, id: string) {
  verify(resource.test(id));
  if (topic === 'subscription_preapproval') return sync(id);
  if (topic === 'subscription_authorized_payment') {
    const i: Invoice = await mp('/authorized_payments/' + id);
    verify(String(i.id) === id);
    return sync(i.preapproval_id, i);
  }
  if (topic === 'payment') {
    const list = await mp('/authorized_payments/search?payment_id=' + id);
    for (const i of list.results as Invoice[])
      if (String(i.payment?.id) === id) await sync(i.preapproval_id, i);
  }
}

const busy = new Set<string>();
export async function manage(account: string, email: string, action: string) {
  verify(!existingAccount(account) && !busy.has(account));
  busy.add(account);
  try {
    let row = contract(account);
    if (
      action !== 'cancel' &&
      row?.mp &&
      (action !== 'refresh' || row.synced < Date.now() - 15000)
    ) {
      await sync(row.mp);
      row = contract(account);
    }
    if (action === 'cancel' && row?.mp) {
      const s = await mp('/preapproval/' + row.mp, 'PUT', {
        status: 'cancelled',
      });
      verify(
        s.id === row.mp &&
          s.status === 'cancelled' &&
          s.external_reference === row.ref
      );
      saveSubscription(s);
    }
    if (action !== 'subscribe' || paidUntil(account) > Date.now()) return;
    if (row?.mp)
      return row.status === 'pending' && row.checkout
        ? safeCheckout(row.checkout)
        : undefined;
    if (row) {
      // A timeout can hide a successful creation. Recover it before any retry.
      const list = await mp(
        '/preapproval/search?payer_email=' +
          encodeURIComponent(email) +
          '&limit=100'
      );
      const found = list.results.find(
        (s: Subscription) => s.external_reference === row?.ref
      );
      if (found) {
        await sync(found.id);
        return contract(account)?.checkout;
      }
      verify(row.created > Date.now() - 86400000);
    }
    row = reserve(account);
    const s: Subscription = await mp(
      '/preapproval',
      'POST',
      {
        reason: 'Tom CRM + Tom · mensal',
        external_reference: row.ref,
        payer_email: email,
        back_url: origin + '/plano?retorno=1',
        status: 'pending',
        auto_recurring: {
          frequency: 1,
          frequency_type: 'months',
          transaction_amount: price,
          currency_id: 'BRL',
        },
      },
      row.ref
    );
    verify(s.external_reference === row.ref);
    saveSubscription(s);
    return contract(account)?.checkout;
  } finally {
    busy.delete(account);
  }
}
