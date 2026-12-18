import { existingAccount, ledger } from '@/aglabs/billing/ledger';
import { ready, sync } from '@/aglabs/billing/provider';
export async function POST(req: Request) {
  const key = process.env.TOM_BILLING_JOB;
  if (!ready() || !key || req.headers.get('authorization') !== 'Bearer ' + key)
    return new Response(null, { status: 403 });
  const db = ledger();
  const batch = db
    .prepare(
      `SELECT account,mp FROM contracts WHERE mp IS NOT NULL AND synced<? AND
 (status!='cancelled' OR modified>?) ORDER BY synced LIMIT 10`
    )
    .all(Date.now() - 3600000, Date.now() - 35 * 86400000);
  let failures = 0;
  for (const row of batch) {
    db.prepare('UPDATE contracts SET synced=? WHERE mp=?').run(
      Date.now(),
      row.mp
    );
    if (existingAccount(String(row.account))) continue;
    try {
      await sync(String(row.mp));
    } catch {
      failures++;
    }
  }
  return Response.json(
    { checked: batch.length, failures },
    { status: failures ? 503 : 200 }
  );
}
