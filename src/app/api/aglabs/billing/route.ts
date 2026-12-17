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
    const { accountId, account, role, supabase, userId } =
      await requireRole('viewer');
    if (!process.env.TOM_BILLING_DB) return Response.json({ enabled: false });
    const row = contract(accountId);
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user || user.id !== userId) return new Response(null, { status: 401 });
    const meta = user.user_metadata;
    const suggested = meta?.checkout_company;
    const company =
      role === 'owner' &&
      !row &&
      !existingAccount(accountId) &&
      !paidUntil(accountId) &&
      account.name === meta?.full_name &&
      typeof suggested === 'string'
        ? suggested.trim().slice(0, 80)
        : '';

    return Response.json(
      {
        enabled: true,
        accountId,
        name: account.name,
        company,
        email: user?.email,
        active: paidUntil(accountId) > Date.now(),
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
    const { accountId, account, supabase, userId } = await requireRole('owner');
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user?.email || user.id !== userId || existingAccount(accountId))
      return new Response(null, { status: 403 });
    const { action, accountId: expected, company } = await req.json();
    if (expected !== accountId) return new Response(null, { status: 409 });
    if (action === 'subscribe') {
      if (!user.email_confirmed_at) return new Response(null, { status: 403 });
      if (company && company !== account.name) {
        const meta = user.user_metadata;
        if (
          contract(accountId) ||
          paidUntil(accountId) ||
          account.name !== meta?.full_name ||
          typeof company !== 'string' ||
          company.length > 80 ||
          company !== meta?.checkout_company
        )
          return new Response(null, { status: 409 });
        const result = await supabase
          .from('accounts')
          .update({ name: company })
          .eq('id', accountId)
          .eq('name', account.name)
          .select('id')
          .single();
        if (result.error || !result.data)
          return new Response(null, { status: 409 });
      }
    }
    if (!['refresh', 'subscribe', 'cancel'].includes(action))
      return new Response(null, { status: 400 });
    const checkout = await manage(accountId, user.email, action);
    return Response.json({ checkout });
  } catch (e) {
    return toErrorResponse(e);
  }
}
