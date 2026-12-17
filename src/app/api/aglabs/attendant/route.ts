import { aiAllowed } from '@/aglabs/billing/ledger'
// AG LABS: the company's managed agent as the dashboard sees it. Members
// read a summary (no endpoint, no key); owners and admins pause or resume
// it. Transferências are the company's (aglabs_assistant, 9036); everything
// else is configured by AG LABS.
import { requireRole, toErrorResponse } from '@/lib/auth/account';
import { supabaseAdmin } from '@/lib/flows/admin-client';
import { boundedJson, json } from '@/aglabs/agenda/http';
import { loadAttendantSummary } from '@/aglabs/attendant/config';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    const { accountId } = await requireRole('viewer');
    return json({ attendant: await loadAttendantSummary(supabaseAdmin(), accountId) });
  } catch (error) {
    return toErrorResponse(error);
  }
}

export async function PATCH(req: Request) {
  try {
    const { accountId } = await requireRole('admin');
    if (!aiAllowed(accountId)) return Response.json({ error: 'Ative o CRM + Tom em Configurações → Plano da empresa.' }, {status:403})
    let body: { paused?: unknown };
    try {
      body = (await boundedJson(req, 1024)) as typeof body;
    } catch {
      return json({ error: 'Pedido inválido.' }, 400);
    }
    if (typeof body?.paused !== 'boolean') return json({ error: 'Pedido inválido.' }, 400);
    const update = { paused: body.paused };
    const { data, error } = await supabaseAdmin()
      .from('aglabs_attendants')
      .update({ ...update, updated_at: new Date().toISOString() })
      .eq('account_id', accountId)
      .select('account_id')
      .maybeSingle();
    if (error) throw error;
    if (!data) return json({ error: 'Atendente não encontrado.' }, 404);
    return json({ attendant: await loadAttendantSummary(supabaseAdmin(), accountId) });
  } catch (error) {
    return toErrorResponse(error);
  }
}
