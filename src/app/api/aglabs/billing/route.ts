import { requireRole, toErrorResponse } from '@/lib/auth/account';
import {
  contract,
  arrangement,
  existingAccount,
  paidUntil,
} from '@/aglabs/billing/ledger';
import { manage, origin, ready } from '@/aglabs/billing/provider';

export const dynamic = 'force-dynamic';
export async function GET() {
  try {
    const { accountId, role } = await requireRole('viewer');
    if (!process.env.TOM_BILLING_DB) return Response.json({ enabled: false });
    const row = contract(accountId);
    return Response.json(
      {
        enabled: true,
        owner: role === 'owner',
        mode: arrangement(accountId),
        ready: ready(),
        status: row?.status,
        until: paidUntil(accountId),
      },
      { headers: { 'Cache-Control': 'private, no-store' } }
    );
  } catch (e) {
    return toErrorResponse(e);
  }
}
export async function POST(req: Request) {
  if (
    !ready() ||
    req.headers.get('origin') !== origin ||
    req.headers.get('content-type') !== 'application/json'
  )
    return new Response(null, { status: 403 });
  try {
    const { accountId, supabase } = await requireRole('owner');
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email || existingAccount(accountId))
      return new Response(null, { status: 403 });
    const { action } = await req.json();
    if (!['refresh', 'subscribe', 'cancel'].includes(action))
      return new Response(null, { status: 400 });
    const checkout = await manage(accountId, user.email, action);
    return Response.json({ checkout });
  } catch (e) {
    return toErrorResponse(e);
  }
}
